// Document text, for topic finding on this Mac: the first 20 KB of each PDF,
// Word, RTF, OpenDocument, Excel (.xlsx), Markdown and plain-text file in the picked folders.
// Only when the user turned on the documents switch. The text goes into
// `body`, which the pipeline guards before it keeps it as passages. A PDF page
// with no text in it (a scan) is read by macOS's text recognition (`scan-text.ts`).
import { open, readFile, stat } from 'node:fs/promises';
import { available, os } from '@uuli/platform';
import { run } from '../util/exec.ts';
import { isOfficeExt, officeText, type OfficeExt } from './office.ts';
import { xlsxText } from './sheets.ts';
import { BARE_PAGE_CHARS, barePage, letters, readScan, SCAN_IMAGE_EXT } from './scan-text.ts';

export const MAX_DOC_CHARS = 20 * 1024;
export const MAX_DOC_BYTES = 50 * 1024 * 1024;

/** Each kind has a `document-<kind>` row in the platform's capability table. */
type DocKind = 'pdf' | 'word' | 'rtf' | 'opendocument' | 'sheet' | 'markdown' | 'text';

/** The document kinds we read, by extension. */
export const DOC_KIND: Record<string, DocKind> = {
  pdf: 'pdf',
  docx: 'word',
  doc: 'word',
  rtf: 'rtf',
  odt: 'opendocument',
  // Excel's workbook (`sheets.ts`). Not .xls or .numbers: neither has a small reader.
  xlsx: 'sheet',
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text'
};

/** Everything but Markdown, which builders have by the thousand. */
export const PREFERRED_DOC = new Set(['pdf', 'word', 'rtf', 'opendocument', 'sheet', 'text']);

/** The kinds the Mac reads with textutil and every other system with `office.ts`. */
const OFFICE_KINDS = new Set<DocKind>(['word', 'rtf', 'opendocument']);

/**
 * The kind of a document whose text this system can read, or null, so a file this system
 * cannot read is never picked and never uses up the cap. Off the Mac, Word, RTF and
 * OpenDocument come from `office.ts`, which reads every extension of theirs but `.doc`.
 */
export function readableKind(ext: string): DocKind | null {
  const lower = ext.toLowerCase();
  const kind = DOC_KIND[lower];
  if (!kind || !available(`document-${kind}`)) return null;
  if (os !== 'darwin' && OFFICE_KINDS.has(kind) && !isOfficeExt(lower)) return null;
  return kind;
}

/** Collapses runs of whitespace and cuts to the cap without splitting a surrogate pair. */
export function collapse(text: string, cap = MAX_DOC_CHARS): string {
  return capped(text.replace(/\s+/g, ' ').trim(), cap);
}

/** `collapse`, but each line kept as a line: a sheet's rows. Empty lines go. */
export function collapseLines(text: string, cap = MAX_DOC_CHARS): string {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return capped(lines.join('\n'), cap);
}

/** Cut to the cap without splitting a surrogate pair. */
function capped(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const out = text.slice(0, cap);
  return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out;
}

export function wordCount(text: string): number {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

export interface DocText {
  /** A requested read stopped before the last page. */
  truncated?: boolean;
  text: string;
  pages?: number;
  /** Pages whose words came from a scan, read by macOS's text recognition. */
  scanned?: number;
}

/** How a document is read: `scans` false leaves a scanned page unread (the voice study). */
export interface ReadOptions {
  scans?: boolean;
  /** Explicit attachments have their own budget. Scanners keep the default. */
  maxChars?: number;
}

/** The first bytes of a plain-text file, decoded as UTF-8. */
async function headText(path: string): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(MAX_DOC_CHARS * 2);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

/** macOS's own converter for Word, RTF and OpenDocument; it never opens an app. */
async function textutil(path: string): Promise<string> {
  const r = await run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', '--', path], {
    timeoutMs: 20_000,
    maxBuffer: 32 * 1024 * 1024
  });
  return r.ok ? r.stdout : '';
}

/**
 * Off the Mac: Word, RTF and OpenDocument text in plain JavaScript. The size is checked before
 * the file is opened, and no more than that size is read.
 */
async function officeFile(path: string, ext: OfficeExt): Promise<string> {
  const { size } = await stat(path);
  if (size > MAX_DOC_BYTES) return '';
  const fh = await open(path, 'r');
  try {
    const data = Buffer.alloc(size);
    const { bytesRead } = await fh.read(data, 0, size, 0);
    return await officeText(data.subarray(0, bytesRead), ext);
  } finally {
    await fh.close();
  }
}

type PdfLoader = typeof import('unpdf');
let pdfLib: Promise<PdfLoader> | null = null;

/** The PDF reader, loaded once and only when a PDF is read. */
function loadPdf(): Promise<PdfLoader> {
  pdfLib ??= import('unpdf');
  return pdfLib;
}

/**
 * Text from the first pages of a PDF, stopping once the cap is reached. A page with next to no
 * text of its own is a scan: with `scans` on, macOS's text recognition reads it (at most
 * `SCAN_PAGES` such pages), and its words take the page's place.
 */
async function pdfText(path: string, scans: boolean, cap: number): Promise<DocText> {
  const { getDocumentProxy } = await loadPdf();
  const data = new Uint8Array(await readFile(path));
  const pdf = await getDocumentProxy(data, {
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0
  });
  const own: string[] = [];
  try {
    let chars = 0;
    for (let p = 1; p <= pdf.numPages && chars < cap; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items)
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ');
      own.push(text);
      chars += text.length;
      page.cleanup();
    }
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
  const bare = own.flatMap((t, i) => (barePage(t) ? [i + 1] : []));
  const read = scans && bare.length ? await readScan(path, { pages: bare }) : null;
  let scanned = 0;
  // A short page with real text of its own (a title page, a last line) reads the same from its
  // picture: only words the picture holds beyond the page's own text make it a scan.
  for (const { page, text } of read?.pages ?? [])
    if (letters(text) >= letters(own[page - 1] ?? '') + BARE_PAGE_CHARS) {
      own[page - 1] = text;
      scanned++;
    }
  return {
    text: own.join('\n'),
    pages: pdf.numPages,
    scanned,
    ...(own.length < pdf.numPages ? { truncated: true } : {})
  };
}

/** The readable text of one document, or null when it has none we can read. */
export async function extractText(
  path: string,
  ext: string,
  opts: ReadOptions = {}
): Promise<DocText | null> {
  const lower = ext.toLowerCase();
  const kind = readableKind(lower);
  if (!kind) return null;
  try {
    const cap = opts.maxChars ?? MAX_DOC_CHARS;
    let out: DocText;
    if (kind === 'pdf') out = await pdfText(path, opts.scans !== false, cap);
    else if (kind === 'markdown' || kind === 'text') out = { text: await headText(path) };
    // A workbook keeps its rows as lines: each is one row, its cells joined by " | ".
    else if (kind === 'sheet') {
      const text = collapseLines(await xlsxText(await readFile(path), cap), cap);
      return text ? { text } : null;
    } else if (os === 'darwin') out = { text: await textutil(path) };
    // `readableKind` let through only the extensions `office.ts` reads.
    else out = { text: isOfficeExt(lower) ? await officeFile(path, lower) : '' };
    const text = collapse(out.text, cap);
    if (!text) return null;
    return {
      text,
      pages: out.pages,
      ...(opts.maxChars && out.truncated ? { truncated: true } : {}),
      ...(out.scanned ? { scanned: out.scanned } : {})
    };
  } catch {
    return null;
  }
}

/** True for an image whose words Uuli can read on this system when asked. */
export function readableImage(ext: string): boolean {
  return SCAN_IMAGE_EXT.has(ext.toLowerCase()) && available('scan-text');
}

/**
 * The words in a photo of paper or any image, read by macOS's text recognition, or null when
 * there are none or this system cannot read them. Only when the user asks about the image.
 */
export async function imageText(path: string, ext: string): Promise<DocText | null> {
  if (!readableImage(ext)) return null;
  const read = await readScan(path).catch(() => null);
  const text = collapse(read?.pages.map((p) => p.text).join('\n') ?? '');
  return text ? { text, pages: 1, scanned: 1 } : null;
}
