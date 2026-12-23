import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractText } from '@uuli/funnel';
import { linuxDocumentFont } from '@uuli/platform';
import { parseMarkdown, toPdf } from '../src/lib/server/live/document.ts';
import { officeDocument } from '../src/lib/server/live/office.ts';

const blocks = parseMarkdown(
  [
    '# Orchard & garden',
    'Café · Καλημέρα · Привет',
    '',
    '1. Meet at the gate.',
    '2. Carry a basket.',
    '',
    '| Fruit | Quantity |',
    '| --- | --- |',
    '| Apricot | 17 |',
    '',
    '\\newpage',
    'Preserve {braces} and <tags>.'
  ].join('\n')
);

for (const ext of ['docx', 'odt', 'rtf', 'pdf'] as const) {
  test(
    `Linux ${ext} reads back headings, tables and non-Latin letters`,
    { skip: process.platform !== 'linux' || (ext === 'pdf' && !linuxDocumentFont()) },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'uuli-round-'));
      t.after(() => rmSync(dir, { force: true, recursive: true }));
      const path = join(dir, 'orchard.' + ext);
      if (ext === 'pdf') {
        const pdf = await toPdf(blocks, 'Garden');
        assert.equal(pdf.pages, 2);
        writeFileSync(path, pdf.bytes);
      } else writeFileSync(path, officeDocument(ext, blocks));
      const read = await extractText(path, ext, { scans: false });
      assert.ok(read);
      for (const word of [
        'Orchard',
        'garden',
        'Café',
        'Καλημέρα',
        'Привет',
        'basket',
        'Apricot',
        '17',
        '{braces}',
        '<tags>'
      ])
        assert.ok(read.text.includes(word), `Missing ${word} from ${read.text}`);
    }
  );
}
