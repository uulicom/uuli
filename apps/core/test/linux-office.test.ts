import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractText } from '@uuli/funnel';
import { linuxDocumentFont } from '@uuli/platform';
import { makeDocument, parseMarkdown, toPdf } from '../src/lib/server/live/document.ts';

const markdown = [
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
].join('\n');

for (const ext of ['docx', 'odt', 'rtf', 'pdf'] as const) {
  test(
    `Portable ${ext} reads back headings, tables and non-Latin letters`,
    { skip: process.platform === 'darwin' || (ext === 'pdf' && !linuxDocumentFont()) },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'uuli-round-'));
      t.after(() => rmSync(dir, { force: true, recursive: true }));
      const path = join(dir, 'orchard.' + ext);
      if (ext === 'pdf') {
        const pdf = await toPdf(parseMarkdown(markdown), 'Garden');
        assert.equal(pdf.pages, 2);
        writeFileSync(path, pdf.bytes);
      } else {
        const made = await makeDocument(markdown, ext, 'Garden');
        assert.ok(made.ok);
        writeFileSync(path, made.bytes);
      }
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

test(
  'Windows crops a private source before resizing, rejects oversize crops and preserves the original',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { windowsPdfPreview } = await import('@uuli/platform');
    const { PDFDocument } = await import('pdf-lib');
    const { convertImage } = await import('../src/lib/server/live/kit.ts');
    const dir = mkdtempSync(join(tmpdir(), 'uuli-image-check-'));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 300]).drawText('Picture');
    const page = join(dir, 'test.pdf');
    writeFileSync(page, await pdf.save());
    const png = await windowsPdfPreview(page);
    assert.ok(png);
    const path = join(dir, "Picture & 'name'.png");
    writeFileSync(path, png);
    const made = await convertImage(path, 'png', { cropWidth: 100, cropHeight: 120, max: 60 });
    assert.ok(made.ok);
    assert.equal(made.bytes.readUInt32BE(16), 50);
    assert.equal(made.bytes.readUInt32BE(20), 60);
    assert.equal((await convertImage(path, 'png', { cropWidth: 2000, cropHeight: 20 })).ok, false);
    assert.deepEqual(readFileSync(path), png);
  }
);
