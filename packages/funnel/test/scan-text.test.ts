// Reading scans on the Mac (scan-text.ts): which PDF pages count as scans, how a read is kept by
// the file's hash, and, where swiftc is here, macOS's own text recognition reading a real scan.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractText, imageText } from '../src/scanners/documents.ts';
import { barePage, readScan, scanHelper } from '../src/scanners/scan-text.ts';
import { makePdf, notMac, tempHome } from './helpers.ts';

let dir: string;
let cleanup: () => void;
const saved = { ...process.env };

before(() => {
  ({ home: dir, cleanup } = tempHome());
  process.env.UULI_HOME = join(dir, 'uuli');
});
after(() => {
  process.env = saved;
  cleanup();
});

/**
 * A stand-in helper: it notes each request it gets and answers `answer`, so a test can count the
 * reads and see what was asked.
 */
function fakeHelper(name: string, answer: object): { bin: string; asked: () => object[] } {
  const bin = join(dir, `${name}.sh`);
  const log = join(dir, `${name}.log`);
  writeFileSync(
    bin,
    `#!/bin/sh\ncat >> '${log}'\necho >> '${log}'\nprintf '%s\\n' '${JSON.stringify(answer)}'\n`
  );
  chmodSync(bin, 0o755);
  return {
    bin,
    asked: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as object)
        : []
  };
}

test('a PDF page with next to no letters of its own counts as a scan', () => {
  assert.equal(barePage(''), true);
  assert.equal(barePage('  \n 3 '), true);
  assert.equal(barePage('Scanned with Lens'), true);
  assert.equal(barePage('Tenancy renewal: the notice period is two months.'), false);
});

test(
  'a read is kept by the file and pages asked, and a read cut short by time is not',
  { skip: notMac('macOS text recognition') },
  async () => {
    const file = join(dir, 'results.png');
    writeFileSync(file, 'not really an image, the stand-in never opens it');
    const helper = fakeHelper('kept', {
      ok: true,
      kind: 'image',
      pageCount: 1,
      pages: [{ page: 1, text: '14 | Dennis Ward | 11 lb 6 oz' }]
    });
    const env = { ...process.env, UULI_SCAN_HELPER: helper.bin };
    const first = await readScan(file, { env });
    assert.deepEqual(first?.pages, [{ page: 1, text: '14 | Dennis Ward | 11 lb 6 oz' }]);
    assert.equal((await readScan(file, { env }))?.pages[0].text, '14 | Dennis Ward | 11 lb 6 oz');
    assert.equal(helper.asked().length, 1, 'the second read came from what was kept');
    assert.deepEqual(helper.asked()[0], { path: file, maxPages: 20, seconds: 30 });

    // Changed bytes are a new file.
    writeFileSync(file, 'another picture');
    await readScan(file, { env });
    assert.equal(helper.asked().length, 2);

    const slow = fakeHelper('slow', {
      ok: true,
      kind: 'pdf',
      pageCount: 40,
      pages: [{ page: 1, text: 'first page' }],
      stopped: 'time'
    });
    const slowEnv = { ...process.env, UULI_SCAN_HELPER: slow.bin };
    const cut = await readScan(file, { env: slowEnv, pages: [1, 2] });
    assert.equal(cut?.stopped, 'time');
    await readScan(file, { env: slowEnv, pages: [1, 2] });
    assert.equal(slow.asked().length, 2, 'a read that ran out of time is asked again');
  }
);

test(
  'a scanned PDF page is read by text recognition and says so; the voice study never asks',
  { skip: notMac('macOS text recognition') },
  async () => {
    // Page 1 has its own text, page 2 is a picture with no text in it.
    const pdf = join(dir, 'Lease renewal.pdf');
    writeFileSync(pdf, makePdf(['Lease renewal for Flat 4, Wren Court', ' ']));
    const helper = fakeHelper('pdf', {
      ok: true,
      kind: 'pdf',
      pageCount: 2,
      pages: [{ page: 2, text: 'Either party may end this lease with two months notice.' }]
    });
    process.env.UULI_SCAN_HELPER = helper.bin;
    try {
      const doc = await extractText(pdf, 'pdf');
      assert.equal(
        doc?.text,
        'Lease renewal for Flat 4, Wren Court Either party may end this lease with two months notice.'
      );
      assert.equal(doc?.scanned, 1);
      assert.deepEqual((helper.asked()[0] as { pages: number[] }).pages, [2], 'only the bare page');

      const own = await extractText(pdf, 'pdf', { scans: false });
      assert.equal(own?.scanned, undefined);
      assert.equal(own?.text, 'Lease renewal for Flat 4, Wren Court');
      assert.equal(helper.asked().length, 1);

      // An image is read only through imageText, which a chat calls when the user asks about it.
      const photo = join(dir, 'letter.jpg');
      writeFileSync(photo, 'a photo of a letter');
      assert.equal(await extractText(photo, 'jpg'), null);
      const fromPhoto = await imageText(photo, 'jpg');
      assert.equal(fromPhoto?.scanned, 1);
      assert.equal(await imageText(photo, 'gif'), null, 'not a kind Uuli reads words in');
    } finally {
      delete process.env.UULI_SCAN_HELPER;
    }
  }
);

/** A one-page PDF of large lines of text, then the same page as a JPEG scan with no text in it. */
function scanOf(lines: string[], out: string): void {
  const content = lines.map((l, i) => `BT /F1 28 Tf 60 ${700 - i * 48} Td (${l}) Tj ET`).join('\n');
  const text = join(dir, 'page.pdf');
  writeFileSync(
    text,
    makePdf(['x'])
      .toString()
      .replace(/BT \/F1 12 Tf 72 720 Td \(x\) Tj ET/, content)
      .replace(/\/Length \d+/, `/Length ${Buffer.byteLength(content)}`)
  );
  const jpg = join(dir, 'page.jpg');
  execFileSync(
    '/usr/bin/sips',
    ['-s', 'format', 'jpeg', '--resampleHeight', '2200', text, '--out', jpg],
    {
      stdio: 'ignore'
    }
  );
  const image = readFileSync(jpg);
  const w = Number(
    /pixelWidth: (\d+)/.exec(
      execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', jpg], { encoding: 'utf8' })
    )?.[1]
  );
  const h = Number(
    /pixelHeight: (\d+)/.exec(
      execFileSync('/usr/bin/sips', ['-g', 'pixelHeight', jpg], { encoding: 'utf8' })
    )?.[1]
  );
  const draw = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>'
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let size = parts[0].length;
  const push = (b: Buffer) => {
    parts.push(b);
    size += b.length;
  };
  objs.forEach((o, i) => {
    offsets.push(size);
    push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`));
  });
  offsets.push(size);
  push(
    Buffer.from(
      `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`
    )
  );
  push(image);
  push(Buffer.from('\nendstream\nendobj\n'));
  offsets.push(size);
  push(Buffer.from(`5 0 obj\n<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`));
  const xref = size;
  push(
    Buffer.from(
      `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    )
  );
  writeFileSync(out, Buffer.concat(parts));
}

const noSwift = (): string | false => {
  if (process.platform !== 'darwin') return 'needs macOS text recognition, which only the Mac has';
  try {
    execFileSync('swiftc', ['--version'], { stdio: 'ignore' });
    return false;
  } catch {
    return 'needs swiftc to build the scan reader';
  }
};

test(
  'macOS text recognition reads a real scan, row by row',
  { skip: noSwift(), timeout: 240_000 },
  async () => {
    const env = { ...process.env, UULI_SCAN_HELPER: undefined, UULI_RESOURCES: undefined };
    const helper = await scanHelper(env);
    assert.ok(helper, 'the helper is built from this checkout');
    const desktop = { UULI_APP: '1', UULI_RESOURCES: dir };
    for (const mode of ['daily', 'fresh']) {
      const dev = { ...desktop, VITE_UULI_DESKTOP_DEV: mode };
      assert.equal(await scanHelper(dev), helper);
      assert.equal(await scanHelper({ ...dev, UULI_SCAN_HELPER: join(dir, 'missing') }), null);
    }
    assert.equal(await scanHelper(desktop), null, 'a packaged app needs its own helper');
    const staged = join(dir, 'server', 'bin', 'uuli-read-scan');
    mkdirSync(join(dir, 'server', 'bin'), { recursive: true });
    writeFileSync(staged, '');
    assert.equal(await scanHelper(desktop), staged);
    const pdf = join(dir, 'scans', 'October results.pdf');
    mkdirSync(join(dir, 'scans'), { recursive: true });
    scanOf(
      [
        'October match results',
        'Peg 12   Gary Pike   9 lb 2 oz',
        'Peg 14   Dennis Ward   11 lb 6 oz'
      ],
      pdf
    );
    const doc = await extractText(pdf, 'pdf');
    assert.equal(doc?.scanned, 1);
    assert.match(doc?.text ?? '', /October match results/);
    // One row stays one line, its peg beside its winner ("lb" may come back as "Ib").
    assert.match(doc?.text ?? '', /Peg 14 (\| )?Dennis Ward (\| )?11 [Il]b 6 oz/);
    rmSync(join(dir, 'scans'), { recursive: true });
  }
);

test(
  'local English OCR reads a picture and a scanned second page, respecting the scans switch',
  { skip: process.platform === 'darwin' },
  async (t) => {
    const { PDFDocument } = await import('pdf-lib');
    const { windowsPdfPreview, linuxPdfPreview } = await import('@uuli/platform');
    const original = await PDFDocument.create();
    original.addPage().drawText('Winter Garden Family Picnic', { x: 45, y: 550, size: 32 });
    const source = join(dir, 'source.pdf');
    writeFileSync(source, await original.save());
    const png = await (process.platform === 'win32' ? windowsPdfPreview : linuxPdfPreview)(source);
    if (!png && process.platform === 'linux') return t.skip('No Poppler rasterizer on this host');
    assert.ok(png);
    const image = join(dir, "Picnic & 'friends'.png");
    writeFileSync(image, png);
    assert.match((await imageText(image, 'png'))?.text ?? '', /Winter Garden/);
    const doc = await PDFDocument.create();
    doc.addPage().drawText('This first page contains ordinary text.');
    doc.addPage().drawImage(await doc.embedPng(png), { x: 0, y: 0, width: 595, height: 842 });
    const scan = join(dir, 'scanned.pdf');
    writeFileSync(scan, await doc.save());
    assert.doesNotMatch(
      (await extractText(scan, 'pdf', { scans: false }))?.text ?? '',
      /Winter Garden/
    );
    const read = await extractText(scan, 'pdf');
    assert.equal(read?.scanned, 1);
    assert.match(read?.text ?? '', /Winter Garden/);
    assert.equal((await readScan(scan, { pages: [2] }))?.pages[0]?.page, 2);
  }
);
