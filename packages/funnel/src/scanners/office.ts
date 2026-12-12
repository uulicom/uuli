// The text of Word (.docx), OpenDocument (.odt) and RTF files in plain JavaScript, for every
// system but the Mac, which keeps its own textutil. Node's own zlib unpacks the one XML part
// that holds the text; nothing else is installed, no other program starts, nothing goes online.
// The old binary Word format (.doc) is not read: no maintained pure-JavaScript reader exists.
import { createInflateRaw } from 'node:zlib';

/**
 * The most XML one document may unpack to. Word's markup is many times the size of its text,
 * and this still holds far more than the 20 KB of text kept, while it bounds a zip bomb (a
 * small file that unpacks to gigabytes) to this much memory.
 */
export const MAX_XML_BYTES = 8 * 1024 * 1024;

/** How each format's text comes out of its bytes. */
const FORMATS = {
  docx: async (data: Buffer) => wordText(await zipPart(data, 'word/document.xml')),
  odt: async (data: Buffer) => openDocumentText(await zipPart(data, 'content.xml')),
  rtf: async (data: Buffer) => rtfText(data.toString('latin1'))
};

export type OfficeExt = keyof typeof FORMATS;

/** True for an extension this module reads; `.doc` is the one Word extension it does not. */
export function isOfficeExt(ext: string): ext is OfficeExt {
  return Object.hasOwn(FORMATS, ext);
}

/**
 * The text of one file's bytes; empty when the file is not a readable document of that kind,
 * a rejection when its packed part is damaged. `extractText` turns both into null.
 */
export function officeText(data: Buffer, ext: OfficeExt): Promise<string> {
  return FORMATS[ext](data);
}

// ---------------------------------------------------------------------------
// Zip: the one part a format keeps its text in

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;

/**
 * The named part of a zip, unpacked and cut at `MAX_XML_BYTES`, as UTF-8 text; empty when the
 * zip has no such part, is encrypted, or packs it in a way other than stored or deflated.
 */
export async function zipPart(zip: Buffer, name: string): Promise<string> {
  // The directory's end record is the last 22 bytes, followed by a comment of up to 64 KB.
  const end = zip.lastIndexOf(END_OF_DIRECTORY);
  if (end < 0 || end < zip.length - 22 - 0xffff || end + 22 > zip.length) return '';
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count && at + 46 <= zip.length; i++) {
    if (zip.readUInt32LE(at) !== DIRECTORY_ENTRY) return '';
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) !== name) {
      at = next;
      continue;
    }
    const local = zip.readUInt32LE(at + 42);
    if (flags & 1 || local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL_HEADER) return '';
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + packed);
    if (method === 0) return raw.subarray(0, MAX_XML_BYTES).toString('utf8');
    if (method === 8) return (await inflatePrefix(raw)).toString('utf8');
    return '';
  }
  return '';
}

/** The first `MAX_XML_BYTES` a deflated stream unpacks to; it stops unpacking there. */
async function inflatePrefix(raw: Buffer): Promise<Buffer> {
  const stream = createInflateRaw();
  stream.end(raw);
  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving the loop early destroys the stream, so the rest is never unpacked.
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_XML_BYTES) break;
  }
  return Buffer.concat(chunks).subarray(0, MAX_XML_BYTES);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name] ?? whole;
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

// The XML is the person's own file, so it may be crafted. Every pattern here stops at the next
// `<`, or runs only where a `>` is sure to follow, and an element is cut out with `indexOf`:
// a pattern that could run past a `<` slowed by the square of the length on tags left open
// (80,000 of them blocked the app for seconds).

/**
 * `xml` without each `name` element and all it holds. The first closing tag ends one, as the
 * patterns this replaced did; one left open runs to the end, as the cap can leave it. An
 * empty one (`<name/>`) is left for the tag strip, so the text after it stays.
 */
function withoutElements(xml: string, name: string): string {
  const open = `<${name}`;
  const close = `</${name}>`;
  const kept: string[] = [];
  let at = 0;
  let from = 0;
  for (;;) {
    const start = xml.indexOf(open, from);
    if (start < 0) break;
    from = start + open.length;
    // Another name that begins the same, like `office:annotation-end`.
    if (!/[\s/>]/.test(xml[from] ?? '')) continue;
    // Each search starts where the last one stopped, so the time grows with the length alone.
    const tagEnd = xml.indexOf('>', from);
    if (tagEnd >= 0 && xml[tagEnd - 1] === '/') {
      from = tagEnd + 1;
      continue;
    }
    kept.push(xml.slice(at, start));
    const end = tagEnd < 0 ? -1 : xml.indexOf(close, tagEnd);
    if (end < 0) return kept.join('');
    at = from = end + close.length;
  }
  kept.push(xml.slice(at));
  return kept.join('');
}

/**
 * The text of Word's document.xml: only what `w:t` holds, so deleted text (`w:delText`) and
 * field codes (`w:instrText`) stay out. A text box is written twice, once as a fallback for
 * old readers; the fallback is dropped so its words count once.
 */
function wordText(xml: string): string {
  const parts: string[] = [];
  const body = withoutElements(xml, 'mc:Fallback');
  for (const m of body.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>|<w:(?:tab|br|cr)\/>|<\/w:p>/g))
    parts.push(m[1] === undefined ? ' ' : decodeXml(m[1]));
  return parts.join('');
}

/**
 * The text of an OpenDocument content.xml. Comments carry their writer's name and deleted text
 * is kept for tracked changes; both stay out.
 */
function openDocumentText(xml: string): string {
  const start = xml.indexOf('<office:body');
  if (start < 0) return '';
  let body = withoutElements(
    withoutElements(xml.slice(start), 'office:annotation'),
    'text:tracked-changes'
  ).replace(/<\/text:(?:p|h)>|<text:(?:s|tab|line-break)(?:\s[^<>]*)?\/>/g, ' ');
  // The cap can cut the last tag in half: a `<` after the last `>` begins it. Cut there, so
  // every `<` left has a `>` after it for the tag strip to stop at.
  const cut = body.indexOf('<', body.lastIndexOf('>') + 1);
  if (cut >= 0) body = body.slice(0, cut);
  return decodeXml(body.replace(/<[^>]*>/g, ''));
}

// ---------------------------------------------------------------------------
// RTF

/** Groups whose text is not the document's: fonts, styles, metadata (the author), pictures. */
const RTF_SKIP = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'info',
  'generator',
  'pict',
  'object',
  'fldinst',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'datastore',
  'xmlnstbl',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf'
]);

/** Control words that stand for a character. */
const RTF_CHARS: Record<string, string> = {
  par: '\n',
  line: '\n',
  sect: '\n',
  page: '\n',
  row: '\n',
  cell: ' ',
  tab: '\t',
  emspace: ' ',
  enspace: ' ',
  emdash: '\u2014',
  endash: '\u2013',
  lquote: '\u2018',
  rquote: '\u2019',
  ldblquote: '\u201c',
  rdblquote: '\u201d',
  bullet: '\u2022'
};

/** Code pages whose WHATWG name is not `windows-<number>`. */
const CODE_PAGES: Record<number, string> = {
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  10000: 'macintosh'
};

function decoderFor(codePage: number): TextDecoder {
  try {
    return new TextDecoder(CODE_PAGES[codePage] ?? `windows-${codePage}`);
  } catch {
    // A code page this Node does not know: RTF's own default reads the ASCII text right.
    return new TextDecoder('windows-1252');
  }
}

const CONTROL_WORD = /\\([a-zA-Z]{1,32})(-?[0-9]{1,10})? ?/y;

/**
 * The most text one RTF file gives. Many times the 20 KB `documents.ts` keeps, so a file of
 * mostly blank lines still fills that once whitespace is collapsed, while a 50 MB RTF of plain
 * text builds no more than this (unbounded, 20 MB of it took about 350 MB of memory).
 */
export const MAX_RTF_CHARS = 256 * 1024;

/**
 * The deepest RTF groups are read. Each open group keeps one entry, so a file of nothing but
 * `{` (20 MB of them took over 1 GB) is read only to here; a document's groups nest far less.
 */
export const MAX_RTF_DEPTH = 1000;

/**
 * The text of an RTF file, given its bytes as Latin-1 so each byte is one character. Bytes
 * written as `\'hh` are decoded in the file's code page, `\uN` is a UTF-16 unit followed by
 * `\ucN` fallback characters that are skipped. Reading stops at `MAX_RTF_CHARS` of text or
 * `MAX_RTF_DEPTH` groups deep.
 */
function rtfText(src: string): string {
  if (!src.startsWith('{\\rtf')) return '';
  let out = '';
  let bytes: number[] = [];
  let decoder = decoderFor(1252);
  const flush = () => {
    if (bytes.length === 0) return;
    out += decoder.decode(Uint8Array.from(bytes));
    bytes = [];
  };
  const stack: { skip: boolean; uc: number }[] = [];
  let skip = false;
  let uc = 1;
  // Fallback characters still to drop after a `\u`.
  let fallback = 0;
  let i = 0;
  while (i < src.length && out.length + bytes.length < MAX_RTF_CHARS) {
    const c = src[i];
    if (c === '{' || c === '}') {
      if (c === '{' && stack.length >= MAX_RTF_DEPTH) break;
      if (c === '{') stack.push({ skip, uc });
      else ({ skip, uc } = stack.pop() ?? { skip, uc });
      fallback = 0;
      i++;
    } else if (c === '\r' || c === '\n') {
      i++;
    } else if (c !== '\\') {
      if (fallback > 0) fallback--;
      else if (!skip) bytes.push(src.charCodeAt(i));
      i++;
    } else {
      CONTROL_WORD.lastIndex = i;
      const word = CONTROL_WORD.exec(src);
      if (word) {
        i = CONTROL_WORD.lastIndex;
        const name = word[1];
        const arg = word[2] === undefined ? undefined : Number(word[2]);
        if (name === 'bin') i += Math.max(0, arg ?? 0);
        else if (RTF_SKIP.has(name)) skip = true;
        else if (name === 'uc') uc = arg ?? 1;
        else if (name === 'ansicpg' && arg !== undefined) {
          flush();
          decoder = decoderFor(arg);
        } else if (name === 'u' && arg !== undefined) {
          if (!skip) {
            flush();
            out += String.fromCharCode(arg < 0 ? arg + 0x10000 : arg);
          }
          fallback = uc;
        } else if (!skip && RTF_CHARS[name] !== undefined) {
          flush();
          out += RTF_CHARS[name];
        }
        continue;
      }
      const symbol = src[i + 1];
      if (symbol === "'") {
        const byte = parseInt(src.slice(i + 2, i + 4), 16);
        i += 4;
        if (Number.isNaN(byte)) continue;
        if (fallback > 0) fallback--;
        else if (!skip) bytes.push(byte);
        continue;
      }
      i += 2;
      if (symbol === '*') skip = true;
      else if (skip) continue;
      else if (symbol === '\\' || symbol === '{' || symbol === '}')
        bytes.push(symbol.charCodeAt(0));
      else if (symbol === '~') bytes.push(0x20);
      else if (symbol === '_') bytes.push(0x2d);
      else if (symbol === '\r' || symbol === '\n') {
        flush();
        out += '\n';
      }
    }
  }
  flush();
  return out;
}
