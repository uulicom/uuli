import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateRawSync } from 'node:zlib';
import { collapse } from '../src/scanners/documents.ts';
import {
  MAX_RTF_CHARS,
  MAX_RTF_DEPTH,
  MAX_XML_BYTES,
  officeText,
  type OfficeExt
} from '../src/scanners/office.ts';
import { makeDocx, makeOdt, makeZip, wordParagraph } from './document-fixtures.ts';
import { notMac, tempHome } from './helpers.ts';

const read = async (data: Buffer, ext: OfficeExt) => collapse(await officeText(data, ext));

test('a Word document gives its paragraphs, without deleted text, field codes or a text box twice', async () => {
  const shed = wordParagraph('Shed key under the pot');
  const body =
    wordParagraph('Plan for the allotment') +
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>' +
    '<w:r><w:t xml:space="preserve">Beans</w:t></w:r><w:r><w:tab/><w:t>&amp; peas</w:t></w:r>' +
    '<w:del><w:r><w:delText>old idea</w:delText></w:r></w:del></w:p>' +
    '<w:p><w:r><w:instrText> HYPERLINK "https://example.org" </w:instrText></w:r>' +
    '<w:r><w:t>see the map</w:t></w:r></w:p>' +
    `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:txbxContent>${shed}</w:txbxContent></mc:Choice>` +
    `<mc:Fallback><w:txbxContent>${shed}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
  const expected = 'Plan for the allotment Beans & peas see the map Shed key under the pot';
  assert.equal(await read(makeDocx(body), 'docx'), expected);
  // A part kept as is, not deflated, reads the same.
  const stored = makeZip([
    {
      name: 'word/document.xml',
      data: `<w:document><w:body>${body}</w:body></w:document>`,
      stored: true
    }
  ]);
  assert.equal(await read(stored, 'docx'), expected);
});

test('an OpenDocument file gives its headings and paragraphs, without comments or deleted text', async () => {
  const text =
    '<text:tracked-changes><text:changed-region text:id="c1"><text:deletion>' +
    '<office:change-info><dc:creator>Wren Okafor</dc:creator></office:change-info>' +
    '<text:p>removed line</text:p></text:deletion></text:changed-region></text:tracked-changes>' +
    '<text:h text:outline-level="1">Kiln log</text:h>' +
    '<text:p>Cone<text:s text:c="2"/>six<text:tab/>firing &lt;slow&gt;</text:p>' +
    '<text:p>Glaze<office:annotation><dc:creator>Wren Okafor</dc:creator>' +
    '<text:p>check this</text:p></office:annotation> held.</text:p>';
  assert.equal(await read(makeOdt(text), 'odt'), 'Kiln log Cone six firing <slow> Glaze held.');
});

test('an RTF file gives its text, without fonts, colours, the author or field codes', async () => {
  const rtf =
    '{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Helvetica;}}{\\colortbl;\\red0\\green0\\blue0;}' +
    '{\\info{\\author Wren Okafor}}{\\*\\generator Fictional Writer;}' +
    "\\f0\\pard Caf\\'e9 opens at nine.\\par Then the \\u8220?market\\u8221? on the quay\\line " +
    '{\\field{\\*\\fldinst HYPERLINK "https://example.org"}{\\fldrslt by the ferry}}, \\{daily\\}.\\par}';
  assert.equal(
    await read(Buffer.from(rtf, 'latin1'), 'rtf'),
    'Café opens at nine. Then the “market” on the quay by the ferry, {daily}.'
  );
  // Bytes written as \'hh are read in the file's own code page.
  const cyrillic = "{\\rtf1\\ansi\\ansicpg1251 \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2}";
  assert.equal(await read(Buffer.from(cyrillic, 'latin1'), 'rtf'), 'Привет');
});

test('a Word document that unpacks to far more than the cap is unpacked only up to the cap', async () => {
  // Words, then twice the cap of empty paragraphs, then a damaged block (final, of the reserved
  // type 3): unpacking past the cap would reach it and fail.
  const xml =
    '<w:document><w:body>' +
    wordParagraph('First words') +
    '<w:p/>'.repeat(Math.ceil((2 * MAX_XML_BYTES) / 6));
  const packed = Buffer.concat([
    deflateRawSync(xml, { finishFlush: constants.Z_SYNC_FLUSH }),
    Buffer.from([0x07])
  ]);
  const bomb = makeZip([{ name: 'word/document.xml', data: packed, deflated: true }]);
  assert.ok(bomb.length < MAX_XML_BYTES / 100, `the file is small: ${bomb.length} bytes`);
  assert.equal(await read(bomb, 'docx'), 'First words');
});

/**
 * Tags left open, 80,000 times: a reader whose time grows with the square of the length takes
 * seconds on these. The bound is generous for a busy machine and far below that.
 */
const OPEN_TAGS = 80_000;
const QUICK_MS = 500;

async function readQuickly(data: Buffer, ext: OfficeExt, what: string): Promise<string> {
  const started = performance.now();
  const text = await read(data, ext);
  const ms = performance.now() - started;
  assert.ok(ms < QUICK_MS, `${what} took ${Math.round(ms)} ms`);
  return text;
}

/** A content.xml the cap cut short: nothing after `body` is closed. */
const cutOdt = (body: string) =>
  makeZip([{ name: 'content.xml', data: `<office:document-content><office:body>${body}` }]);

test('a Word document full of tags left open is read in time that grows with its length', async () => {
  const before = wordParagraph('Before');
  for (const tag of ['<mc:Fallback>', '<w:t ']) {
    const docx = makeDocx(before + tag.repeat(OPEN_TAGS));
    assert.equal(await readQuickly(docx, 'docx', tag), 'Before');
  }
});

test('an OpenDocument file full of tags left open is read in time that grows with its length', async () => {
  const before = '<text:p>Before</text:p>';
  for (const tag of ['<office:annotation>', '<text:tracked-changes>', '<text:s ']) {
    const odt = makeOdt(before + tag.repeat(OPEN_TAGS));
    assert.equal(await readQuickly(odt, 'odt', tag), 'Before');
  }
  assert.equal(await readQuickly(cutOdt(before + '<'.repeat(OPEN_TAGS)), 'odt', '<'), 'Before');
});

test('an OpenDocument comment the cap left open stays out, and an empty one keeps the text after it', async () => {
  const cut =
    '<text:p>Glaze held.</text:p><office:annotation><dc:creator>Wren Okafor</dc:creator>' +
    '<text:p>check the ki';
  assert.equal(await read(cutOdt(cut), 'odt'), 'Glaze held.');
  const empty =
    '<text:p>One<office:annotation office:name="a"/> two<office:annotation-end office:name="a"/>' +
    ' three<office:annotation><dc:creator>Wren Okafor</dc:creator></office:annotation> four</text:p>';
  assert.equal(await read(makeOdt(empty), 'odt'), 'One two three four');
});

test('an RTF file of plain text far past the budget is read only up to MAX_RTF_CHARS', async () => {
  const rtf = Buffer.from(`{\\rtf1\\ansi ${'word '.repeat(MAX_RTF_CHARS)}}`, 'latin1');
  const text = await officeText(rtf, 'rtf');
  assert.ok(text.length <= MAX_RTF_CHARS, `${text.length} characters`);
  assert.ok(text.startsWith('word word'), text.slice(0, 20));
});

test('an RTF file nested deeper than MAX_RTF_DEPTH gives the text before the nesting', async () => {
  const rtf = `{\\rtf1 Before${'{'.repeat(MAX_RTF_DEPTH)} after${'}'.repeat(MAX_RTF_DEPTH)}}`;
  assert.equal(await read(Buffer.from(rtf, 'latin1'), 'rtf'), 'Before');
});

test('a file that is not the document it claims to be gives no text', async () => {
  assert.equal(await officeText(Buffer.from('not a zip at all'), 'docx'), '');
  assert.equal(await officeText(makeZip([{ name: 'other.xml', data: '<a/>' }]), 'docx'), '');
  assert.equal(await officeText(makeDocx(wordParagraph('Hidden')), 'odt'), '');
  assert.equal(await officeText(Buffer.from('Plain words, no RTF header.'), 'rtf'), '');
  // An encrypted part (flag bit 0) is never unpacked.
  const locked = makeDocx(wordParagraph('Locked'));
  const entry = locked.lastIndexOf(Buffer.from('word/document.xml')) - 46;
  locked.writeUInt16LE(1, entry + 8);
  assert.equal(await officeText(locked, 'docx'), '');
  // A damaged packed part rejects, which `extractText` turns into null.
  const damaged = makeZip([
    { name: 'word/document.xml', data: Buffer.from([0x07]), deflated: true }
  ]);
  await assert.rejects(officeText(damaged, 'docx'), /invalid block type/);
});

test(
  "office.ts reads the Word, OpenDocument and RTF files the Mac's textutil writes",
  { skip: notMac('textutil') },
  async () => {
    const { home, cleanup } = tempHome();
    try {
      const source = join(home, 'note.txt');
      writeFileSync(source, 'Tide tables for the harbour walk.');
      for (const ext of ['docx', 'odt', 'rtf'] as const) {
        const out = join(home, `note.${ext}`);
        execFileSync('/usr/bin/textutil', ['-convert', ext, '-output', out, source]);
        assert.match(await read(readFileSync(out), ext), /Tide tables for the harbour walk/, ext);
      }
    } finally {
      cleanup();
    }
  }
);
