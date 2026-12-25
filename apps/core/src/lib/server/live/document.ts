// A chat's documents: the AI writes Markdown and Uuli makes the file on this computer.
// PDFKit lays out the PDF, using a system font for letters outside the standard set.
// Windows and Linux write Word, RTF and ODT from the parsed blocks. macOS uses textutil on HTML.
// The resulting document is never opened and no network is needed (rule 4).
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { picturesFor, pictureLine, type Visuals, type Picture } from './visuals.ts';
import { os, run, unavailable, linuxDocumentFont } from '@uuli/platform';

/** The kinds of document Uuli makes, by the file's extension. */
export const DOC_FORMATS = ['pdf', 'docx', 'rtf', 'odt', 'html', 'png'] as const;
export type DocFormat = (typeof DOC_FORMATS)[number];

/** What each kind is called on the card and in Uuli's answers. */
export const DOC_NAMES: Record<DocFormat, string> = {
  pdf: 'PDF',
  docx: 'Word document',
  rtf: 'RTF document',
  odt: 'OpenDocument',
  html: 'web page',
  png: 'PNG image'
};

export function formatOf(path: string): DocFormat | null {
  const ext = extname(path).slice(1).toLowerCase();
  if (ext === 'htm') return 'html';
  return (DOC_FORMATS as readonly string[]).includes(ext) ? (ext as DocFormat) : null;
}

/** A piece of a line in one style. */
export interface Run {
  text: string;
  bold?: true;
  italic?: true;
  code?: true;
}

export type Block =
  | { type: 'picture'; alt: string; picture: Picture }
  | { type: 'heading'; level: number; runs: Run[] }
  | { type: 'paragraph'; runs: Run[] }
  | { type: 'list'; ordered: boolean; items: { depth: number; runs: Run[] }[] }
  | { type: 'quote'; runs: Run[] }
  | { type: 'code'; text: string }
  | { type: 'table'; head: Run[][]; rows: Run[][][] }
  | { type: 'rule' }
  | { type: 'page' };

/** A line of only `\newpage` (or `\pagebreak`, or `<!-- new page -->`) ends a page. */
const PAGE_BREAK = /^\s*(?:\\(?:newpage|pagebreak)|<!--\s*(?:new\s*page|page\s*break)\s*-->)\s*$/i;

// A backslash keeps the next mark as itself; it stands in a private-use letter while parsing.
const ESCAPED = /\\([\\`*_[\]#|>-])/g;
const hold = (s: string) =>
  s.replace(ESCAPED, (_m, c: string) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
const release = (s: string) =>
  s.replace(/[-]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

const INLINE =
  /`([^`]+)`|(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\2|(\*|_)(?=\S)([\s\S]+?)(?<=\S)\4|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** The runs of one line of Markdown: bold, italic, code, and a link's text with its address. */
function inline(s: string, style: Omit<Run, 'text'> = {}): Run[] {
  const out: Run[] = [];
  const push = (text: string, st: Omit<Run, 'text'>) => {
    if (!text) return;
    const last = out.at(-1);
    const same =
      last &&
      !!last.bold === !!st.bold &&
      !!last.italic === !!st.italic &&
      !!last.code === !!st.code;
    if (same) last.text += release(text);
    else out.push({ text: release(text), ...st });
  };
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    push(s.slice(at, m.index), style);
    if (m[1] !== undefined) push(m[1], { ...style, code: true });
    else if (m[3] !== undefined) out.push(...inline(m[3], { ...style, bold: true }));
    else if (m[5] !== undefined) out.push(...inline(m[5], { ...style, italic: true }));
    else if (m[6] !== undefined) {
      out.push(...inline(m[6], style));
      push(` (${m[7]})`, style);
    }
    at = m.index + m[0].length;
  }
  push(s.slice(at), style);
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => inline(c.trim()));

/** Markdown to blocks: headings, paragraphs, lists, quotes, code, tables, rules and page ends. */
export function parseMarkdown(md: string, pictures = new Map<string, Picture>()): Block[] {
  const lines = hold(md.replace(/\r\n?/g, '\n')).split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ type: 'paragraph', runs: inline(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      out.push({ type: 'code', text: release(body.join('\n')) });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const visual = pictureLine.exec(release(line).trim());
    if (visual && pictures.has(visual[2])) {
      flush();
      out.push({ type: 'picture', alt: visual[1], picture: pictures.get(visual[2])! });
      continue;
    }
    if (PAGE_BREAK.test(line)) {
      flush();
      out.push({ type: 'page' });
      continue;
    }
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      flush();
      out.push({ type: 'heading', level: h[1].length, runs: inline(h[2]) });
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ type: 'rule' });
      continue;
    }
    if (
      line.includes('|') &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')
    ) {
      flush();
      const head = cells(line);
      const rows: Run[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++)
        rows.push(cells(lines[i]));
      i--;
      out.push({ type: 'table', head, rows });
      continue;
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flush();
      const ordered = /\d/.test(item[2]);
      const last = out.at(-1);
      const list =
        last?.type === 'list' && last.ordered === ordered
          ? last
          : (out.push({ type: 'list', ordered, items: [] }),
            out.at(-1) as Block & { type: 'list' });
      list.items.push({
        depth: Math.min(3, Math.floor(item[1].length / 2)),
        runs: inline(item[3])
      });
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flush();
      const last = out.at(-1);
      if (last?.type === 'quote') last.runs.push({ text: ' ' }, ...inline(quote[1]));
      else out.push({ type: 'quote', runs: inline(quote[1]) });
      continue;
    }
    // A line under a list item that is indented belongs to that item.
    const last = out.at(-1);
    if (!para.length && last?.type === 'list' && /^\s{2,}\S/.test(line)) {
      last.items.at(-1)!.runs.push({ text: ' ' }, ...inline(line.trim()));
      continue;
    }
    para.push(line.trim());
    if (/ {2,}$/.test(line)) flush();
  }
  flush();
  return out;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const runsHtml = (runs: Run[]) =>
  runs
    .map((r) => {
      let t = esc(r.text);
      if (r.code) t = `<code>${t}</code>`;
      if (r.italic) t = `<em>${t}</em>`;
      if (r.bold) t = `<strong>${t}</strong>`;
      return t;
    })
    .join('');

/** The document's title: its first heading, else the name given. */
export function titleOf(blocks: Block[], fallback: string): string {
  const h = blocks.find((b) => b.type === 'heading');
  return h && h.type === 'heading' ? h.runs.map((r) => r.text).join('') : fallback;
}

/** A plain, readable web page of the blocks. Every word is escaped; nothing loads from anywhere. */
export function toHtml(blocks: Block[], title: string): string {
  const body = blocks
    .map((b) => {
      switch (b.type) {
        case 'picture':
          return `<img style="max-width:100%;height:auto" alt="${esc(b.alt)}" src="data:image/png;base64,${b.picture.bytes.toString('base64')}">`;
        case 'heading':
          return `<h${b.level}>${runsHtml(b.runs)}</h${b.level}>`;
        case 'paragraph':
          return `<p>${runsHtml(b.runs)}</p>`;
        case 'quote':
          return `<blockquote>${runsHtml(b.runs)}</blockquote>`;
        case 'code':
          return `<pre><code>${esc(b.text)}</code></pre>`;
        case 'rule':
          return '<hr>';
        case 'page':
          return '<div style="break-after: page; page-break-after: always"></div>';
        case 'table':
          return `<table><thead><tr>${b.head.map((c) => `<th>${runsHtml(c)}</th>`).join('')}</tr></thead><tbody>${b.rows
            .map((r) => `<tr>${r.map((c) => `<td>${runsHtml(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table>`;
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul';
          return `<${tag}>${b.items
            .map(
              (it) =>
                `<li${it.depth ? ` style="margin-inline-start:${it.depth * 1.5}em"` : ''}>${runsHtml(it.runs)}</li>`
            )
            .join('')}</${tag}>`;
        }
      }
    })
    .join('\n');
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
body { font-family: -apple-system, Helvetica, Arial, sans-serif; font-size: 11pt; line-height: 1.45; max-width: 44em; margin: 2em auto; padding: 0 1em; }
h1 { font-size: 20pt; } h2 { font-size: 15pt; } h3 { font-size: 12.5pt; }
table { border-collapse: collapse; margin: 0.5em 0; }
th, td { border: 1px solid #999; padding: 3pt 6pt; text-align: start; vertical-align: top; }
pre, code { font-family: Menlo, Courier, monospace; font-size: 9.5pt; }
blockquote { margin-inline-start: 1em; padding-inline-start: 0.8em; border-inline-start: 3px solid #ccc; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

// What the standard PDF fonts can write: Latin-1 and the few Windows-1252 marks.
const NOT_STANDARD = /[^\u0000-ÿ‘’‚“”„–—•…€™†‡‰]/;
/** A Mac font with most of the world's letters, for a document the standard fonts cannot write. */
const WIDE_FONT = '/System/Library/Fonts/Supplemental/Arial Unicode.ttf';

export type PaperSize = 'LETTER' | 'A4';

/** US Letter where the user's region uses it, A4 elsewhere. */
function paper(): PaperSize {
  try {
    const region = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).maximize()
      .region;
    return region && ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE'].includes(region) ? 'LETTER' : 'A4';
  } catch {
    return 'A4';
  }
}

const allText = (blocks: Block[]): string =>
  blocks
    .map((b) =>
      b.type === 'code'
        ? b.text
        : b.type === 'rule' || b.type === 'page' || b.type === 'picture'
          ? ''
          : b.type === 'list'
            ? b.items.map((i) => i.runs.map((r) => r.text).join('')).join(' ')
            : b.type === 'table'
              ? [...b.head, ...b.rows.flat()].map((c) => c.map((r) => r.text).join('')).join(' ')
              : b.runs.map((r) => r.text).join('')
    )
    .join(' ');

/** A laid-out PDF of the blocks, and how many pages it has. */
export async function toPdf(
  blocks: Block[],
  title: string,
  bodySize = 11,
  pageSize = paper()
): Promise<{ bytes: Buffer; pages: number }> {
  const { default: PDFDocument } = await import('pdfkit');
  const margin = 56;
  const doc = new PDFDocument({
    size: pageSize,
    margin,
    bufferPages: true,
    info: { Title: title, Creator: 'Uuli' }
  });
  const parts: Buffer[] = [];
  doc.on('data', (b: Buffer) => parts.push(b));
  const ended = new Promise<void>((r) => doc.on('end', () => r()));
  const fontFile = NOT_STANDARD.test(allText(blocks))
    ? os === 'linux'
      ? linuxDocumentFont()
      : WIDE_FONT
    : undefined;
  const wide = fontFile && existsSync(fontFile);
  if (wide) doc.registerFont('wide', readFileSync(fontFile));
  const fontFor = (r: Partial<Run>) =>
    wide
      ? 'wide'
      : r.code
        ? 'Courier'
        : r.bold && r.italic
          ? 'Helvetica-BoldOblique'
          : r.bold
            ? 'Helvetica-Bold'
            : r.italic
              ? 'Helvetica-Oblique'
              : 'Helvetica';
  const left = doc.page.margins.left;
  const width = () => doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  /** One run of styled text, wrapped, starting at x. */
  const write = (runs: Run[], size: number, x: number, w: number, extra: Partial<Run> = {}) => {
    const list = runs.length ? runs : [{ text: '' }];
    list.forEach((r, k) => {
      doc.font(fontFor({ ...r, ...extra })).fontSize(((r.code ? size - 1 : size) * bodySize) / 11);
      const opts = { width: w, lineGap: 2, continued: k < list.length - 1 };
      if (k === 0) doc.text(r.text, x, doc.y, opts);
      else doc.text(r.text, opts);
    });
  };
  const SIZES = [0, 20, 15.5, 13, 11.5, 11, 11];
  for (const b of blocks) {
    switch (b.type) {
      case 'picture': {
        const { bytes, width: w, height: h } = b.picture;
        const scale = Math.min(width() / w, ((bottom() - doc.page.margins.top) * 0.52) / h);
        if (doc.y + h * scale > bottom()) doc.addPage();
        const y = doc.y;
        doc.image(bytes, left + (width() - w * scale) / 2, y, { width: w * scale });
        doc.x = left;
        doc.y = y + h * scale + 10;
        break;
      }
      case 'heading': {
        if (doc.y > bottom() - 60) doc.addPage();
        doc.moveDown(b.level <= 2 ? 0.6 : 0.4);
        write(b.runs, SIZES[b.level], left, width(), { bold: true });
        doc.moveDown(0.3);
        break;
      }
      case 'paragraph':
        write(b.runs, 11, left, width());
        doc.moveDown(0.6);
        break;
      case 'quote': {
        const top = doc.y;
        doc.fillColor('#444444');
        write(b.runs, 11, left + 14, width() - 14, { italic: true });
        doc.fillColor('black');
        doc
          .moveTo(left + 3, top)
          .lineTo(left + 3, doc.y)
          .lineWidth(2)
          .strokeColor('#cccccc')
          .stroke();
        doc.moveDown(0.6);
        break;
      }
      case 'list': {
        b.items.forEach((it, k) => {
          const indent = Math.max(16, bodySize * 2);
          const x = left + 4 + it.depth * indent;
          if (doc.y > bottom() - 20) doc.addPage();
          const y = doc.y;
          doc.font(wide ? 'wide' : 'Helvetica').fontSize(bodySize);
          doc.text(b.ordered ? `${k + 1}.` : '•', x, y, { width: indent, lineBreak: false });
          doc.y = y;
          write(it.runs, 11, x + indent, width() - (x + indent - left));
          doc.moveDown(0.2);
        });
        doc.moveDown(0.4);
        break;
      }
      case 'code': {
        doc.font(wide ? 'wide' : 'Courier').fontSize((9.5 * bodySize) / 11);
        const h = doc.heightOfString(b.text, { width: width() - 12 }) + 10;
        if (doc.y + h > bottom() && h < bottom() - margin) doc.addPage();
        doc
          .rect(left, doc.y, width(), Math.min(h, bottom() - doc.y))
          .fill('#f2f2f2')
          .fillColor('black');
        doc.text(b.text, left + 6, doc.y + 5, { width: width() - 12 });
        doc.moveDown(0.8);
        break;
      }
      case 'page':
        // A new page, unless nothing is on this one yet.
        if (doc.y > doc.page.margins.top + 1) doc.addPage();
        break;
      case 'rule':
        doc.moveDown(0.3);
        doc
          .moveTo(left, doc.y)
          .lineTo(left + width(), doc.y)
          .lineWidth(0.7)
          .strokeColor('#999999')
          .stroke();
        doc.moveDown(0.6);
        break;
      case 'table': {
        const n = Math.max(b.head.length, ...b.rows.map((r) => r.length), 1);
        const cw = width() / n;
        const plain = (c: Run[] | undefined) => (c ?? []).map((r) => r.text).join('');
        const row = (cellsOf: Run[][], head: boolean) => {
          doc.font(fontFor({ bold: head || undefined })).fontSize((10 * bodySize) / 11);
          const h =
            Math.max(
              ...Array.from({ length: n }, (_, k) =>
                doc.heightOfString(plain(cellsOf[k]) || ' ', { width: cw - 10 })
              )
            ) + 8;
          if (doc.y + h > bottom()) doc.addPage();
          const y = doc.y;
          for (let k = 0; k < n; k++) {
            if (head)
              doc
                .rect(left + k * cw, y, cw, h)
                .fill('#eeeeee')
                .fillColor('black');
            doc
              .rect(left + k * cw, y, cw, h)
              .lineWidth(0.6)
              .strokeColor('#999999')
              .stroke();
            doc.font(fontFor({ bold: head || undefined })).fontSize((10 * bodySize) / 11);
            doc.text(plain(cellsOf[k]), left + k * cw + 5, y + 4, { width: cw - 10 });
          }
          doc.x = left;
          doc.y = y + h;
        };
        if (b.head.length) row(b.head, true);
        for (const r of b.rows) row(r, false);
        doc.moveDown(0.8);
        break;
      }
    }
    doc.x = left;
  }
  const pages = doc.bufferedPageRange().count;
  doc.end();
  await ended;
  return { bytes: Buffer.concat(parts), pages };
}

/** What a document came out as, or Uuli's words for why it did not. */
export type Made =
  | { ok: true; bytes: Buffer; pages?: number; pictures?: number; title: string }
  | { ok: false; message: string };

/** Makes one document of `format` from `markdown`. `name` is the title when it has no heading. */
export async function makeDocument(
  markdown: string,
  format: DocFormat,
  name: string,
  bodySize?: number,
  pageSize?: PaperSize,
  visuals: Visuals = {}
): Promise<Made> {
  if (pageSize && format !== 'pdf')
    return { ok: false, message: 'Paper size applies only to a PDF.' };
  if (
    bodySize !== undefined &&
    (format !== 'pdf' || !Number.isFinite(bodySize) || bodySize < 8 || bodySize > 72)
  )
    return { ok: false, message: 'Choose a PDF body size between 8 and 72 points.' };
  const pictures = await picturesFor(markdown, visuals);
  if (typeof pictures === 'string') return { ok: false, message: pictures };
  if (pictures.size && !['png', 'pdf', 'html'].includes(format))
    return {
      ok: false,
      message:
        'That document renderer cannot embed images. Ask before changing the requested format.'
    };
  const blocks = parseMarkdown(markdown, pictures);
  const count = blocks.filter((b) => b.type === 'picture').length;
  if ((pictures.size && count < pictures.size) || (visuals.drawings?.length && !pictures.size))
    return { ok: false, message: 'Give each illustration a reference on its own line.' };
  if (format === 'png') {
    const single = blocks[0];
    if (blocks.length !== 1 || single.type !== 'picture')
      return { ok: false, message: 'For a PNG provide only one picture reference.' };
    return { ok: true, bytes: single.picture.bytes, title: single.alt || name, pictures: 1 };
  }
  if (!blocks.length) return { ok: false, message: 'The document is empty: give its text.' };
  const title = titleOf(blocks, name);
  if (format === 'pdf') {
    try {
      const { bytes, pages } = await toPdf(blocks, title, bodySize, pageSize);
      return { ok: true, bytes, pages, title, ...(count ? { pictures: count } : {}) };
    } catch (e) {
      console.error('uuli: could not make a PDF', e);
      return { ok: false, message: 'Uuli could not lay out that PDF.' };
    }
  }
  const html = toHtml(blocks, title);
  if (format === 'html')
    return {
      ok: true,
      bytes: Buffer.from(html, 'utf8'),
      title,
      ...(count ? { pictures: count } : {})
    };
  if (unavailable('word-documents'))
    return {
      ok: false,
      message: 'Word, RTF and ODT export are unavailable on this computer. A PDF works here.'
    };
  if (os === 'linux' || os === 'win32') {
    try {
      const { officeDocument } = await import('./office.ts');
      return { ok: true, bytes: officeDocument(format, blocks), title };
    } catch {
      return { ok: false, message: `Uuli could not make that ${DOC_NAMES[format]}.` };
    }
  }
  // textutil reads the page from a file of its own and writes the document beside it.
  const dir = mkdtempSync(join(tmpdir(), 'uuli-doc-'));
  try {
    const from = join(dir, 'in.html');
    const to = join(dir, `out.${format}`);
    writeFileSync(from, html, { mode: 0o600 });
    const r = await run(
      '/usr/bin/textutil',
      ['-convert', format, '-format', 'html', '-noload', '-nostore', '-output', to, from],
      { timeoutMs: 30_000 }
    );
    if (!r.ok || !existsSync(to)) {
      console.error('uuli: textutil could not make a document', r.code, r.stderr.slice(0, 300));
      return { ok: false, message: `Uuli could not make that ${DOC_NAMES[format]}.` };
    }
    return { ok: true, bytes: readFileSync(to), title };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A size in Uuli's words: 34 KB, 1.2 MB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
