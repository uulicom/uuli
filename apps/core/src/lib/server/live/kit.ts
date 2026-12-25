// The rest of a chat's document kit, all on this Mac with nothing to install: spreadsheets (.xlsx
// written here, .csv as text), images converted, resized and cropped by macOS's sips, and PDFs
// combined, split and cut to pages by pdf-lib. No network, nothing opened or launched (rule 4).
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { run, unavailable, linuxImage, windowsImage, os } from '@uuli/platform';

/** The largest file a kit tool reads or makes. */
export const KIT_MAX_BYTES = 100 * 1024 * 1024;

export type Cell = string | number | boolean | null;
export interface Sheet {
  name?: string;
  rows: Cell[][];
}

/** The most rows and cells one spreadsheet may have. */
export const SHEET_ROWS_MAX = 50_000;
export const SHEET_CELLS_MAX = 500_000;

// A formula that reaches outside the workbook, or runs something, is written as text instead.
const REACHING =
  /\b(WEBSERVICE|HYPERLINK|IMPORT\w*|FILTERXML|RTD|CALL|REGISTER(\.ID)?|EXEC|DDE\w*)\s*\(|\|/i;

/** Whether a cell's text is a formula Uuli writes as one. */
const formulaOf = (s: string): string | null =>
  /^=[^=]/.test(s) && !REACHING.test(s) ? s.slice(1) : null;

const xml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Characters XML 1.0 cannot hold.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');

/** A column's letters: 0 is A, 26 is AA. */
export function columnName(n: number): string {
  let s = '';
  for (let k = n + 1; k > 0; k = Math.floor((k - 1) / 26))
    s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

/** Sheet names as Excel allows them: no []:*?/\, 31 letters at most, each once. */
function sheetNames(sheets: Sheet[]): string[] {
  const used = new Set<string>();
  return sheets.map((s, i) => {
    const base =
      (s.name ?? '')
        .replace(/[[\]:*?/\\]/g, ' ')
        .trim()
        .slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++)
      name = `${base.slice(0, 31 - String(k).length - 1)} ${k}`;
    used.add(name.toLowerCase());
    return name;
  });
}

function sheetXml(rows: Cell[][]): string {
  const widths: number[] = [];
  const body = rows
    .map((row, r) => {
      const cells = row
        .map((v, c) => {
          if (v === null || v === undefined || v === '') return '';
          const ref = `${columnName(c)}${r + 1}`;
          const style = r === 0 ? ' s="1"' : '';
          const shown = String(v);
          widths[c] = Math.max(widths[c] ?? 8, Math.min(60, shown.length + 2));
          if (typeof v === 'number' && Number.isFinite(v))
            return `<c r="${ref}"${style}><v>${v}</v></c>`;
          if (typeof v === 'boolean') return `<c r="${ref}"${style} t="b"><v>${v ? 1 : 0}</v></c>`;
          const f = formulaOf(shown);
          if (f !== null) return `<c r="${ref}"${style}><f>${xml(f)}</f></c>`;
          return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(shown)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  const cols = widths.length
    ? `<cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w ?? 8}" customWidth="1"/>`).join('')}</cols>`
    : '';
  // The first row is the header: bold, and kept in view while scrolling.
  const pane =
    rows.length > 1
      ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols}<sheetData>${body}</sheetData></worksheet>`;
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** An Excel workbook (.xlsx) of the sheets: the first row of each bold and frozen. */
export function toXlsx(sheets: Sheet[]): Buffer {
  const names = sheetNames(sheets);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/>${names
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`
        )
        .join('')}</Types>`
    ),
    '_rels/.rels': strToU8(
      `${head}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    ),
    'xl/workbook.xml': strToU8(
      `${head}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${names
        .map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `${head}<Relationships xmlns="${PKG}">${names
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join(
          ''
        )}<Relationship Id="rId${names.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`
    ),
    'xl/styles.xml': strToU8(
      `${head}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`
    )
  };
  sheets.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.rows))));
  return Buffer.from(zipSync(files, { level: 6 }));
}

/**
 * CSV of one sheet, quoted where it needs it. A cell that a spreadsheet app would run as a formula
 * reaching outside is started with an apostrophe, so it opens as text.
 */
export function toCsv(rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@]/.test(s) && REACHING.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Why a spreadsheet's rows are refused, or null. */
export function sheetsProblem(sheets: unknown): string | null {
  if (!Array.isArray(sheets) || !sheets.length) return 'Give at least one sheet with its rows.';
  let rows = 0;
  let cells = 0;
  for (const s of sheets as Sheet[]) {
    if (!s || !Array.isArray(s.rows)) return 'Each sheet needs rows: a list of lists of cells.';
    rows += s.rows.length;
    for (const r of s.rows) {
      if (!Array.isArray(r)) return 'Each row is a list of cells.';
      cells += r.length;
      for (const v of r)
        if (v !== null && !['string', 'number', 'boolean'].includes(typeof v))
          return 'A cell is text, a number, true or false, or empty.';
    }
  }
  if (rows > SHEET_ROWS_MAX || cells > SHEET_CELLS_MAX)
    return `That is more than one spreadsheet may hold (${SHEET_ROWS_MAX} rows, ${SHEET_CELLS_MAX} cells).`;
  return null;
}

/** The kinds of image sips writes, by extension. */
const IMAGE_FORMATS: Record<string, string> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  heic: 'heic',
  tif: 'tiff',
  tiff: 'tiff',
  gif: 'gif',
  bmp: 'bmp'
};

export const imageFormatOf = (path: string): string | null =>
  IMAGE_FORMATS[extname(path).slice(1).toLowerCase()] ?? null;

export interface ImageAsk {
  /** The longest side, in pixels. */
  max?: number;
  width?: number;
  height?: number;
  /** Cut to this size around the middle, before any resizing. */
  cropWidth?: number;
  cropHeight?: number;
}

export type Kit =
  { ok: true; bytes: Buffer; detail?: string; pages?: number } | { ok: false; message: string };

const px = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 20_000;

/** One image, converted to `format` and cut or resized as asked, by sips into a folder of its own. */
export async function convertImage(from: string, format: string, ask: ImageAsk): Promise<Kit> {
  if (unavailable('image-convert'))
    return { ok: false, message: 'Image conversion is unavailable on this computer.' };
  for (const k of ['max', 'width', 'height', 'cropWidth', 'cropHeight'] as const)
    if (ask[k] !== undefined && !px(ask[k]))
      return { ok: false, message: `${k} is a whole number of pixels, 1 to 20,000.` };
  if ((ask.cropWidth === undefined) !== (ask.cropHeight === undefined))
    return { ok: false, message: 'A crop needs both crop_width and crop_height.' };
  const dir = mkdtempSync(join(tmpdir(), 'uuli-image-'));
  try {
    const out = join(dir, `out.${format === 'jpeg' ? 'jpg' : format}`);
    if (os === 'linux' || os === 'win32') {
      if (!['jpeg', 'png', 'bmp', 'tiff'].includes(format) && !(os === 'win32' && format === 'gif'))
        return {
          ok: false,
          message:
            os === 'linux'
              ? 'Choose JPEG, PNG, BMP or TIFF for image output on Linux.'
              : 'Choose JPEG, PNG, GIF, BMP or TIFF for image output on Windows.'
        };
      const convert = os === 'win32' ? windowsImage : linuxImage;
      const converted = await convert(from, out, format, ask).catch(() => null);
      return converted
        ? { ok: true, ...converted }
        : {
            ok: false,
            message:
              'Uuli couldn’t convert that image. Check the file type, image size and crop dimensions.'
          };
    }
    const args = ['-s', 'format', format];
    if (ask.cropWidth) args.push('-c', String(ask.cropHeight), String(ask.cropWidth));
    if (ask.width && ask.height) args.push('-z', String(ask.height), String(ask.width));
    else if (ask.width) args.push('--resampleWidth', String(ask.width));
    else if (ask.height) args.push('--resampleHeight', String(ask.height));
    if (ask.max) args.push('-Z', String(ask.max));
    const r = await run('/usr/bin/sips', [...args, from, '--out', out], { timeoutMs: 60_000 });
    let bytes: Buffer;
    try {
      bytes = readFileSync(out);
    } catch {
      console.error('uuli: sips could not change an image', r.code, r.stderr.slice(0, 300));
      return { ok: false, message: 'Uuli could not read that as an image.' };
    }
    const size = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', out], {
      timeoutMs: 10_000
    });
    const w = size.stdout.match(/pixelWidth:\s*(\d+)/)?.[1];
    const h = size.stdout.match(/pixelHeight:\s*(\d+)/)?.[1];
    return { ok: true, bytes, ...(w && h ? { detail: `${w} × ${h}` } : {}) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Page numbers from words like "1-3, 5, 8-" in a document of `count` pages, from 0, or Uuli's words
 * for why they are wrong. Empty: every page.
 */
export function pagesOf(asked: string | undefined, count: number): number[] | string {
  if (!asked?.trim()) return Array.from({ length: count }, (_, i) => i);
  const out: number[] = [];
  for (const part of asked.split(',')) {
    const m = part.trim().match(/^(\d+)?\s*(-)?\s*(\d+)?$/);
    if (!m || (!m[1] && !m[3])) return `"${part.trim()}" is not a page or a range like 2-5.`;
    const a = m[1] ? Number(m[1]) : 1;
    const b = m[2] ? (m[3] ? Number(m[3]) : count) : a;
    if (a < 1 || b > count || a > b)
      return `The document has ${count} pages; ${part.trim()} is not in it.`;
    for (let p = a; p <= b; p++) out.push(p - 1);
  }
  return out;
}

/** One PDF of the pages asked from each source, in order: a merge, a split or pages taken out. */
export async function combinePdfs(
  sources: { bytes: Buffer; pages?: string; shown: string }[]
): Promise<Kit> {
  const { PDFDocument } = await import('pdf-lib');
  const out = await PDFDocument.create();
  for (const s of sources) {
    let doc;
    try {
      doc = await PDFDocument.load(s.bytes, { ignoreEncryption: false });
    } catch {
      return { ok: false, message: `${s.shown} could not be read as a PDF (it may be locked).` };
    }
    const pages = pagesOf(s.pages, doc.getPageCount());
    if (typeof pages === 'string') return { ok: false, message: `${s.shown}: ${pages}` };
    for (const p of await out.copyPages(doc, pages)) out.addPage(p);
  }
  if (!out.getPageCount()) return { ok: false, message: 'No pages were asked for.' };
  out.setCreator('Uuli');
  const bytes = Buffer.from(await out.save());
  return { ok: true, bytes, pages: out.getPageCount() };
}
