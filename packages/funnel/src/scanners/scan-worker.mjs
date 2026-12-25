// One disposable worker per scanned document. The language and engine live in
// the installed package. There is no downloader, cloud service or shared OCR state.
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { linuxImage, linuxPdfPreview, os, windowsImage, windowsPdfPreview } from '@uuli/platform';

const require = createRequire(import.meta.url);
const { dir, bytes, pages, maxPages } = workerData;
const input = join(dir, 'input');
const pageFile = join(dir, 'page.pdf');
const output = join(dir, 'preview.png');

async function picture() {
  await writeFile(input, bytes, { mode: 0o600, flag: 'wx' });
  const convert = os === 'win32' ? windowsImage : linuxImage;
  const result = await convert(input, output, 'png', { max: 2600 });
  return result?.bytes;
}

async function render(doc, number) {
  const { PDFDocument } = await import('pdf-lib');
  const sheet = await PDFDocument.create();
  const [page] = await sheet.copyPages(doc, [number - 1]);
  const { width, height } = page.getSize();
  if (!(width > 0 && height > 0 && width <= 10000 && height <= 10000)) return null;
  sheet.addPage(page);
  await writeFile(pageFile, await sheet.save(), { mode: 0o600, flag: 'wx' });
  try {
    return await (os === 'win32' ? windowsPdfPreview(pageFile) : linuxPdfPreview(pageFile));
  } finally {
    await rm(pageFile, { force: true });
    await rm(output, { force: true });
  }
}

async function scan() {
  const pdf = Buffer.from(bytes.buffer, bytes.byteOffset, 5).toString('ascii') === '%PDF-';
  const doc = pdf
    ? await (await import('pdf-lib')).PDFDocument.load(bytes, { updateMetadata: false })
    : null;
  const count = doc?.getPageCount() ?? 1;
  const selected = pages ?? Array.from({ length: Math.min(count, maxPages) }, (_, i) => i + 1);
  if (!selected.length || selected.some((n) => !Number.isSafeInteger(n) || n < 1 || n > count))
    throw Error();
  const engine = await require('tesseract.js-core/tesseract-core-lstm.js')({
    print: () => {},
    printErr: () => {}
  });
  const data = require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz');
  engine.FS.writeFile('/eng.traineddata', gunzipSync(readFileSync(data)));
  const api = new engine.TessBaseAPI();
  try {
    if (api.Init('/', 'eng', 1) !== 0) throw Error();
    parentPort.postMessage({ kind: pdf ? 'pdf' : 'image', pageCount: count });
    for (const number of selected) {
      const png = workerData.windowPng ? bytes : doc ? await render(doc, number) : await picture();
      if (!png) throw Error();
      engine.FS.writeFile('/input', png);
      if (api.SetImageFile(1, 0) !== 0) throw Error();
      if (workerData.windowPng) {
        // Screen redaction needs line locations, not just plain text.
        api.SetPageSegMode(11);
        if (api.Recognize(null) !== 0) throw Error();
        const tsv = api.GetTSVText(0);
        if (typeof tsv !== 'string' || tsv.length > 1000000) throw Error();
        parentPort.postMessage({ tsv });
        return;
      }
      const text = api.GetUTF8Text();
      api.Clear();
      engine.FS.unlink('/input');
      if (typeof text !== 'string') throw Error();
      parentPort.postMessage({ page: number, text: text.slice(0, 100000) });
    }
    parentPort.postMessage({ done: true, limited: !pages && count > maxPages });
  } finally {
    api.End();
    engine.destroy(api);
  }
}
scan().catch(() => parentPort.postMessage({ failed: true }));
