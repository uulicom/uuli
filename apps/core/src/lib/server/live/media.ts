import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { record } from '../diagnostics.ts';
import { mediaView, pictureOf, type Item, type ChangeSet } from './changes.ts';
import { image, hashOf, KEEP_DAYS } from './journal.ts';
import { videoType } from './video.ts';
import { ANY_MAX_BYTES } from './write-scope.ts';
import { os, linuxPdfPreview, windowsPdfPreview } from '@uuli/platform';
import { convertImage } from './kit.ts';

// Rasterize one page locally. No PDF actions, embedded scripts or remote assets in the webview.
async function pageImage(bytes: Buffer, page: number) {
  if (bytes.toString('latin1', 0, 5) !== '%PDF-') return null;
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPageCount();
  if (page > pages) return null;
  const sheet = await PDFDocument.create();
  const [single] = await sheet.copyPages(doc, [page - 1]);
  const { width, height } = single.getSize();
  if (!(width > 0 && height > 0 && width <= 10000 && height <= 10000)) return null;
  sheet.addPage(single);
  const dir = await mkdtemp(join(tmpdir(), 'uuli-preview-'));
  try {
    const path = join(dir, 'page.pdf');
    await writeFile(path, await sheet.save(), { mode: 0o600 });
    if (os === 'linux' || os === 'win32') {
      const bytes = await (os === 'linux' ? linuxPdfPreview(path) : windowsPdfPreview(path));
      return bytes ? { bytes, type: 'image/png', pages } : null;
    }
    const rendered = await convertImage(path, 'png', { max: 1600 });
    return rendered.ok ? { bytes: rendered.bytes, type: 'image/png', pages } : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function render(set: ChangeSet, item: Item, kind: string, page: number) {
  const svg = kind === 'image' && /[.]svg$/i.test(item.path);
  if (kind === 'image' && !svg) return pictureOf(set, item.id);
  const hash = item.state === 'waiting' ? item.blob : item.last;
  const bytes = hash ? image(hash) : typeof item.text === 'string' ? Buffer.from(item.text) : null;
  if (
    !bytes ||
    !bytes.length ||
    bytes.length > (kind === 'video' ? ANY_MAX_BYTES : 24 * 1024 * 1024) ||
    (hash && hashOf(bytes) !== hash)
  )
    return 'snapshot' as const;
  if (svg) return bytes.length <= 1_000_000 ? { type: 'text/plain;charset=utf-8', bytes } : null;
  if (kind === 'video') {
    const type = videoType(item.path, bytes);
    return type ? { type, bytes } : null;
  }
  if (kind === 'pdf') return pageImage(bytes, page);
  if (
    kind === 'audio' &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WAVE'
  )
    return { type: 'audio/wav', bytes };
  if (kind === 'html' && !bytes.includes(0)) return { type: 'text/plain;charset=utf-8', bytes };
  return null;
}

export async function mediaOf(set: ChangeSet, id: string, revision: string | null, page: number) {
  const item = set.items.find((x) => x.id === id);
  const media = item && mediaView(item);
  if (
    !item ||
    !media ||
    revision !== media.revision ||
    Date.parse(set.at) < Date.now() - KEEP_DAYS * 86400000 ||
    !Number.isSafeInteger(page) ||
    page < 1
  )
    return null;
  const result = await render(set, item, media.type, page).catch(() => null);
  const ok = result && result !== 'snapshot' && mediaView(item)?.revision === revision;
  if (ok) record('file.preview', { kind: media.type, outcome: 'ready' });
  else
    record(
      'file.preview',
      {
        kind: media.type,
        outcome: 'unavailable',
        reason: result === 'snapshot' ? 'snapshot' : result ? 'revision' : 'render'
      },
      'error'
    );
  return ok ? result : null;
}
