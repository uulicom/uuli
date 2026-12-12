// A chat's read_file opens an Excel workbook (.xlsx) as text: each sheet by name, one row a line,
// cells joined by " | ", a formula as its saved value or, with none saved, as the formula. The
// old .xls and Numbers files are said by name. Every workbook here is invented.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('read-sheet', { scan: true });
const home = join(root, 'home');
const { readFile } = await import('#lib/server/live/files.ts');
const { toXlsx } = await import('#lib/server/live/kit.ts');

const docs = join(home, 'Documents');
mkdirSync(docs, { recursive: true });
const access: AccessChoice = { sources: { files: true }, folders: [docs], liveReads: true };

test('read_file reads a workbook as its sheets and rows, never as "not text"', async () => {
  writeFileSync(
    join(docs, 'Allotment costs.xlsx'),
    toXlsx([
      {
        name: 'Spring',
        rows: [
          ['Item', 'Cost'],
          ['Seed potatoes', 12.5],
          ['Netting', 9],
          ['Total', '=SUM(B2:B3)']
        ]
      },
      { name: 'Who pays', rows: [['Plot 14', 'Odile']] }
    ])
  );
  const read = await readFile('~/Documents/Allotment costs.xlsx', 1, 50, access);
  const text = read.lines.map((l) => l.passage?.passage ?? l.text).join('\n');
  assert.equal(
    text,
    [
      'Sheet: Spring',
      'Item | Cost',
      'Seed potatoes | 12.5',
      'Netting | 9',
      'Total | =SUM(B2:B3)',
      'Sheet: Who pays',
      'Plot 14 | Odile'
    ].join('\n')
  );
  assert.match(read.lines[0].passage?.head ?? '', /lines 1 to 7 of 7/);
});

test('an old .xls or a Numbers file is said by name, with what would work', async () => {
  writeFileSync(join(docs, 'Old budget.xls'), Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 1, 2, 0]));
  const read = await readFile('~/Documents/Old budget.xls', 1, 50, access);
  assert.match(JSON.stringify(read), /old-style Excel file \(\.xls\).*\.xlsx or \.csv/);
});
