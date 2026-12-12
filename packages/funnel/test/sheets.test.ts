// Excel workbooks read as text (`sheets.ts`): each sheet named, rows as lines, cells joined by
// " | ", a formula as its saved value. Every workbook here is invented.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractText, readableKind } from '../src/scanners/documents.ts';
import { xlsxText } from '../src/scanners/sheets.ts';
import { makeXlsx, makeZip } from './document-fixtures.ts';
import { tempHome } from './helpers.ts';

const BUDGET = makeXlsx([
  {
    name: 'March',
    rows: [
      ['Item', 'Planned', 'Spent'],
      ['Allotment seeds', 18, 22.5],
      ['Bus pass', 64, 64],
      [null, null, null],
      ['Total', { formula: 'SUM(B2:B3)', value: 82 }, { formula: 'SUM(C2:C3)', value: 86.5 }],
      ['Left', null, { formula: 'IF(C5>B5,"Over","Under")', value: 'Over' }]
    ]
  },
  { name: 'Notes & ideas', rows: [['Ask Wren about the <shared> mower']] }
]);

test('a workbook reads as each sheet by name, then its rows, cells joined by " | "', async () => {
  assert.equal(
    await xlsxText(BUDGET, 20_000),
    [
      'Sheet: March',
      'Item | Planned | Spent',
      'Allotment seeds | 18 | 22.5',
      'Bus pass | 64 | 64',
      'Total | 82 | 86.5',
      // An empty cell keeps its place, so a value stays under its heading.
      'Left |  | Over',
      'Sheet: Notes & ideas',
      'Ask Wren about the <shared> mower'
    ].join('\n')
  );
});

test('a workbook is read through extractText like any document, its rows kept as lines and capped', async () => {
  assert.equal(readableKind('xlsx'), 'sheet');
  // The old binary format and Apple Numbers are not read.
  assert.equal(readableKind('xls'), null);
  assert.equal(readableKind('numbers'), null);
  const { home, cleanup } = tempHome();
  after(cleanup);
  const path = join(home, 'Budget.xlsx');
  writeFileSync(path, BUDGET);
  const doc = await extractText(path, 'xlsx');
  assert.ok(doc);
  assert.match(doc.text, /^Sheet: March\nItem \| Planned \| Spent\n/);
  // A long sheet stops at the cap.
  const rows = Array.from({ length: 4000 }, (_, i) => [`Row ${i} of the long list`, i]);
  const long = join(home, 'Long.xlsx');
  writeFileSync(long, makeXlsx([{ name: 'Log', rows }]));
  const cut = await extractText(long, 'xlsx');
  assert.ok(cut && cut.text.length <= 20 * 1024 && cut.text.length > 15_000);
});

test('a zip that is no workbook, or one with a sheet left open, gives what it can and never hangs', async () => {
  assert.equal(
    await xlsxText(makeZip([{ name: 'word/document.xml', data: '<w:document/>' }]), 1000),
    ''
  );
  const open = makeZip([
    {
      name: 'xl/workbook.xml',
      data: '<workbook><sheets><sheet name="Odd" sheetId="1" r:id="rId1"/></sheets></workbook>'
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: '<sheetData>' + '<row><c><v>1</v>'.repeat(20_000)
    }
  ]);
  const started = Date.now();
  const text = await xlsxText(open, 1000);
  assert.ok(Date.now() - started < 2000);
  assert.match(text, /^Sheet: Odd\n1/);
});
