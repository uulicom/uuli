// One mail as Apple Mail keeps it (`.emlx`): the message's own bytes, parsed on this Mac. The
// plain text part is preferred, an HTML part is turned into text, quoted replies and signatures are
// trimmed, and an attachment is named. Only `mailFiles`, called with "Read attachments" on, decodes
// an attachment, and only a PDF or an Office file whose bytes are that format. Nothing here reads a
// file or the network: the caller hands in the bytes. Every loop is bounded by the input's length,
// since a mail may be crafted.

/** A mail's headers by lower-case name, each once (the first), folded lines joined. */
export type Headers = Map<string, string>;

export interface ParsedMail {
  headers: Headers;
  /** The readable text: the plain part, else the HTML part as text. Empty when there is none. */
  text: string;
  /** File names of the parts that are attachments. Never their contents. */
  attachments: string[];
  /** Sent to a list or in bulk: a newsletter, a shop's offer, an automated notice. */
  bulk: boolean;
}

/** The most bytes of one mail read, the most parts walked, and the deepest nesting followed. */
export const MAIL_MAX_BYTES = 2_000_000;
const MAX_PARTS = 200;
const MAX_DEPTH = 8;

/** The most bytes of one mail read for its attachments, with "Read attachments" on. */
export const ATTACHED_MAIL_MAX_BYTES = 25_000_000;
/** The largest attachment decoded, in bytes once decoded. A larger one stays named only. */
export const ATTACHMENT_MAX_BYTES = 10_000_000;

/**
 * The attachments Uuli may read, by the extension of their name, and the first bytes a file of
 * that format starts with. A file whose bytes are not its format is never decoded further. Never a
 * picture, and never `.doc`, which has no reader here.
 */
export const ATTACHMENT_FORMATS = {
  pdf: '%PDF-',
  docx: 'PK\x03\x04',
  xlsx: 'PK\x03\x04',
  odt: 'PK\x03\x04',
  rtf: '{\\rtf'
} as const;

export type AttachmentFormat = keyof typeof ATTACHMENT_FORMATS;

/** An attachment's format from its name, or null when it is not one Uuli reads. */
export function attachmentFormat(name: string): AttachmentFormat | null {
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(ATTACHMENT_FORMATS, ext) ? (ext as AttachmentFormat) : null;
}

/** One attachment's decoded bytes, of a format Uuli reads. */
export interface MailFile {
  name: string;
  format: AttachmentFormat;
  bytes: Buffer;
}

/**
 * The message inside an `.emlx` file: the first line is its length in bytes, then the message,
 * then Apple's own plist (flags), which is left unread. A file without the length line is read
 * whole, as a plain message.
 */
export function emlxMessage(bytes: Buffer, max = MAIL_MAX_BYTES): Buffer {
  const nl = bytes.indexOf(0x0a);
  const head = nl > 0 && nl < 20 ? bytes.subarray(0, nl).toString('latin1').trim() : '';
  if (!/^\d+$/.test(head)) return bytes.subarray(0, max);
  const length = Math.min(Number(head), max);
  return bytes.subarray(nl + 1, nl + 1 + length);
}

/** Splits a part into its header block and body, at the first blank line. */
function splitPart(raw: Buffer): { head: string; body: Buffer } {
  const crlf = raw.indexOf('\r\n\r\n');
  const lf = raw.indexOf('\n\n');
  const at = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf : lf;
  if (at < 0) return { head: raw.toString('latin1'), body: Buffer.alloc(0) };
  const gap = at === crlf ? 4 : 2;
  return { head: raw.subarray(0, at).toString('latin1'), body: raw.subarray(at + gap) };
}

/** Header lines as a map: continuation lines folded in, names lower-cased, the first kept. */
export function parseHeaders(head: string): Headers {
  const out: Headers = new Map();
  const lines = head.split(/\r?\n/);
  let name = '';
  let value = '';
  const flush = () => {
    if (name && !out.has(name)) out.set(name, value.trim());
  };
  for (const line of lines) {
    if (/^[ \t]/.test(line) && name) {
      value += ` ${line.trim()}`;
      continue;
    }
    flush();
    const colon = line.indexOf(':');
    name = colon > 0 ? line.slice(0, colon).trim().toLowerCase() : '';
    value = colon > 0 ? line.slice(colon + 1) : '';
  }
  flush();
  return out;
}

/** Bytes as text in a charset. An unknown charset reads as UTF-8; Latin-1 is never wrong. */
export function decodeCharset(bytes: Buffer, charset: string | undefined): string {
  const name = (charset ?? 'utf-8').trim().toLowerCase().replace(/^"|"$/g, '');
  try {
    return new TextDecoder(name === 'us-ascii' || name === 'ascii' ? 'utf-8' : name).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** Quoted-printable bytes decoded: soft line breaks joined, `=XX` as the byte. */
function quotedPrintable(body: Buffer): Buffer {
  const s = body.toString('latin1').replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(s.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

/** A part's body as its bytes, its transfer encoding undone. */
function transferDecoded(body: Buffer, encoding: string | undefined): Buffer {
  const e = (encoding ?? '').trim().toLowerCase();
  if (e === 'base64')
    return Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (e === 'quoted-printable') return quotedPrintable(body);
  return body;
}

/** A header value's main word and its parameters: `text/plain; charset=utf-8`. */
export function headerParams(value: string | undefined): {
  value: string;
  params: Map<string, string>;
} {
  const [main = '', ...rest] = (value ?? '').split(';');
  const params = new Map<string, string>();
  for (const p of rest) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const key = p.slice(0, eq).trim().toLowerCase().replace(/\*$/, '');
    let v = p
      .slice(eq + 1)
      .trim()
      .replace(/^"|"$/g, '');
    // RFC 2231: charset''percent-encoded.
    const ext = /^([^']*)'[^']*'(.*)$/.exec(v);
    if (ext && p.slice(0, eq).trim().endsWith('*')) {
      try {
        v = decodeURIComponent(ext[2]);
      } catch {
        v = ext[2];
      }
    }
    if (!params.has(key)) params.set(key, v);
  }
  return { value: main.trim().toLowerCase(), params };
}

/** Encoded words in a header (`=?utf-8?B?...?=`, `=?iso-8859-1?Q?...?=`) as text. */
export function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(
      /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
      (_, charset: string, kind: string, text: string) => {
        const bytes =
          kind.toLowerCase() === 'b'
            ? Buffer.from(text, 'base64')
            : quotedPrintable(Buffer.from(text.replace(/_/g, ' '), 'latin1'));
        return decodeCharset(bytes, charset);
      }
    )
    .trim();
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  pound: '£',
  euro: '€',
  copy: '©'
};

/** HTML entities and character references decoded. */
function entities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref.toLowerCase()] ?? whole;
    const code =
      ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * An HTML mail as the text a person reads: head, styles, scripts and quoted blocks out; a line
 * break for each block, list items as "- ", cells kept apart.
 */
export function htmlToText(html: string): string {
  return entities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<\/(p|div|h[1-6]|li|tr|table|ul|ol|section|article|header|footer)\s*>/gi, '\n')
      .replace(/<\/t[dh]\s*>/gi, ' \t ')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/**
 * A reply's own words: the quoted mail under it and the sign-off block left out. Cuts at the first
 * "On <day>, <someone> wrote:" line, an "Original Message" or forwarded header, a "From:" header
 * block, or the "-- " signature line, and drops lines quoted with ">".
 */
export function trimQuoted(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (/^-- ?$/.test(line)) break;
    if (/^-{2,}\s*(original message|forwarded message)\s*-{2,}$/i.test(t)) break;
    if (/^(on|le|am|el)\b.{0,200}\b(wrote|a écrit|schrieb|escribió)\s*:$/i.test(t)) break;
    // A wrapped "On ... wrote:" over two lines.
    if (/^on\b/i.test(t) && /wrote:$/i.test(`${t} ${(lines[i + 1] ?? '').trim()}`)) break;
    if (/^from:\s/i.test(t) && /^(sent|date|to|subject):\s/i.test((lines[i + 1] ?? '').trim()))
      break;
    if (t.startsWith('>')) continue;
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface Walk {
  plain: string[];
  html: string[];
  attachments: string[];
  parts: number;
  /** Present only for `mailFiles`: the attachments decoded. */
  files?: MailFile[];
}

/**
 * An attachment part's bytes, when the walk collects files and the part is a format Uuli reads, no
 * larger than the cap, and its decoded bytes start as that format does. Else nothing is decoded.
 */
function fileOf(name: string, body: Buffer, encoding: string | undefined): MailFile | null {
  const format = attachmentFormat(name);
  if (!format) return null;
  // Base64 is four characters for three bytes: a part this long cannot fit the cap decoded.
  if (body.length > (ATTACHMENT_MAX_BYTES * 4) / 3 + 4096) return null;
  const bytes = transferDecoded(body, encoding);
  if (bytes.length > ATTACHMENT_MAX_BYTES) return null;
  const magic = Buffer.from(ATTACHMENT_FORMATS[format], 'latin1');
  if (!bytes.subarray(0, magic.length).equals(magic)) return null;
  return { name, format, bytes };
}

function walk(raw: Buffer, depth: number, into: Walk): void {
  if (into.parts++ >= MAX_PARTS || depth > MAX_DEPTH) return;
  const { head, body } = splitPart(raw);
  const h = parseHeaders(head);
  const type = headerParams(h.get('content-type') ?? 'text/plain');
  const disposition = headerParams(h.get('content-disposition'));
  const name = disposition.params.get('filename') ?? type.params.get('name');
  if (type.value.startsWith('multipart/')) {
    const boundary = type.params.get('boundary');
    if (!boundary) return;
    const marker = Buffer.from(`--${boundary}`, 'latin1');
    let at = body.indexOf(marker);
    while (at >= 0 && into.parts < MAX_PARTS) {
      const start = body.indexOf(0x0a, at + marker.length);
      if (start < 0) break;
      // The closing marker is "--boundary--".
      if (body.subarray(at + marker.length, at + marker.length + 2).toString('latin1') === '--')
        break;
      const next = body.indexOf(marker, start + 1);
      const end = next >= 0 ? next : body.length;
      walk(body.subarray(start + 1, end), depth + 1, into);
      at = next;
    }
    return;
  }
  if (disposition.value === 'attachment' || (name && !type.value.startsWith('text/'))) {
    if (!name) return;
    const named = decodeWords(name).slice(0, 200);
    into.attachments.push(named);
    if (into.files) {
      const file = fileOf(named, body, h.get('content-transfer-encoding'));
      if (file) into.files.push(file);
    }
    return;
  }
  if (type.value === 'message/rfc822') return;
  const bytes = transferDecoded(body, h.get('content-transfer-encoding'));
  const text = decodeCharset(bytes, type.params.get('charset'));
  if (type.value === 'text/plain' || type.value === '') into.plain.push(text);
  else if (type.value === 'text/html') into.html.push(text);
}

/** Whether a mail's headers say it went to a list or in bulk. */
export function isBulk(h: Headers): boolean {
  const precedence = (h.get('precedence') ?? '').toLowerCase();
  return (
    h.has('list-unsubscribe') ||
    h.has('list-id') ||
    precedence === 'bulk' ||
    precedence === 'list' ||
    (h.get('auto-submitted') ?? 'no').toLowerCase() !== 'no'
  );
}

/**
 * The attachments of one mail (the message, not the `.emlx` wrapper) that Uuli reads: PDFs and
 * Office files, each decoded from the mail's own part, up to `ATTACHED_MAIL_MAX_BYTES` of the mail.
 * Only with "Read attachments" on. A picture or any other file is never decoded.
 */
export function mailFiles(raw: Buffer): MailFile[] {
  const into: Walk = { plain: [], html: [], attachments: [], parts: 0, files: [] };
  walk(raw.subarray(0, ATTACHED_MAIL_MAX_BYTES), 0, into);
  return into.files ?? [];
}

/** One mail's bytes (the message, not the `.emlx` wrapper) parsed. */
export function parseMail(raw: Buffer): ParsedMail {
  const message = raw.subarray(0, MAIL_MAX_BYTES);
  const into: Walk = { plain: [], html: [], attachments: [], parts: 0 };
  walk(message, 0, into);
  const headers = parseHeaders(splitPart(message).head);
  const plain = into.plain.join('\n\n').trim();
  const text = plain || htmlToText(into.html.join('\n\n'));
  return {
    headers,
    text: trimQuoted(text.replace(/\r\n/g, '\n')),
    attachments: into.attachments,
    bulk: isBulk(headers)
  };
}
