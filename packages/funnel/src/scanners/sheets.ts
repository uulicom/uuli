// The text of an Excel workbook (.xlsx), in plain JavaScript on every system: each sheet by its
// name, then its rows, one line each, the cells joined by " | ". A formula reads as the value
// Excel saved with it, never as the formula. The same zip reader as Word's (`office.ts`): nothing
// is installed, no program starts, nothing goes online. The old binary format (.xls) and Apple
// Numbers (.numbers) are not read: neither has a small pure-JavaScript reader.
// Decision: docs/decisions/2026-12-08_uuli-reads-spreadsheets.md.
import { decodeXml, zipPart } from './office.ts';

/** Joins the cells of a row. */
export const CELL_JOIN = ' | ';
/** The most rows read from one sheet; the text cap usually stops far sooner. */
const MAX_ROWS = 5_000;
/** The most columns read in one row: a sheet can claim column XFD (16,384) for one stray cell. */
const MAX_COLUMNS = 64;

/** One sheet's name and where its XML is, in workbook order. */
interface SheetRef {
  name: string;
  part: string;
}

/**
 * Each `name` element in `xml`, as its opening tag and what it holds, found with `indexOf` so the
 * time grows with the length alone: the file is the person's own and may be crafted
 * (`office.ts` says why). One left open runs to the end; an empty one (`<c/>`) holds nothing.
 */
function* elements(xml: string, name: string): Generator<[string, string]> {
  const open = `<${name}`;
  const close = `</${name}>`;
  let from = 0;
  for (;;) {
    const start = xml.indexOf(open, from);
    if (start < 0) return;
    from = start + open.length;
    // Another name that begins the same, like `<cols>` for `<c`.
    if (!/[\s/>]/.test(xml[from] ?? '')) continue;
    const tagEnd = xml.indexOf('>', from);
    if (tagEnd < 0) return;
    const tag = xml.slice(start, tagEnd + 1);
    if (xml[tagEnd - 1] === '/') {
      from = tagEnd + 1;
      yield [tag, ''];
      continue;
    }
    const end = xml.indexOf(close, tagEnd);
    const body = xml.slice(tagEnd + 1, end < 0 ? xml.length : end);
    from = end < 0 ? xml.length : end + close.length;
    yield [tag, body];
  }
}

/** The value of `name="..."` in one tag, decoded. */
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decodeXml(m[1]) : null;
};

/** The sheets, in the order the workbook shows them, each with the part that holds it. */
async function sheetsOf(zip: Buffer): Promise<SheetRef[]> {
  const book = await zipPart(zip, 'xl/workbook.xml');
  const rels = await zipPart(zip, 'xl/_rels/workbook.xml.rels');
  const target = new Map<string, string>();
  for (const [tag] of elements(rels, 'Relationship')) {
    const id = attr(tag, 'Id');
    const to = attr(tag, 'Target');
    if (!id || !to) continue;
    // Targets are relative to xl/, or absolute from the zip's root.
    target.set(id, to.startsWith('/') ? to.slice(1) : `xl/${to.replace(/^\.\//, '')}`);
  }
  const out: SheetRef[] = [];
  for (const [tag] of elements(book, 'sheet')) {
    const name = attr(tag, 'name');
    const id = attr(tag, 'r:id');
    const part = id ? target.get(id) : undefined;
    // A hidden sheet is still the person's own data, and read like the others.
    if (name && part) out.push({ name, part });
  }
  return out;
}

/** Each shared string's text, in order: what a cell of type "s" points to by number. */
async function sharedStrings(zip: Buffer): Promise<string[]> {
  const xml = await zipPart(zip, 'xl/sharedStrings.xml');
  const out: string[] = [];
  for (const [, body] of elements(xml, 'si')) out.push(runsText(body));
  return out;
}

/** The text of every `<t>` in a string item or an inline string, its rich-text runs joined. */
function runsText(xml: string): string {
  // Phonetic hints (`rPh`, the reading of Japanese text) are not the cell's words.
  let text = '';
  for (const [, body] of elements(xml.replace(/<rPh\b[^<>]*>[^]*?<\/rPh>/g, ''), 't'))
    text += decodeXml(body);
  return text;
}

/** The column a cell reference names, 0 first: "C7" is 2. */
function columnOf(ref: string | null): number | null {
  const m = ref ? /^([A-Z]{1,3})\d/.exec(ref) : null;
  if (!m) return null;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** One cell's value as the sheet shows it, near enough: a formula as its saved value. */
function cellText(open: string, body: string, shared: readonly string[]): string {
  const type = attr(open, 't');
  if (type === 'inlineStr') return runsText(body);
  const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
  if (v === undefined) {
    // A formula saved with no value (a workbook a program wrote, never opened in Excel) reads as
    // the formula, so the cell is not taken for empty.
    const f = /<f(?:\s[^<>]*)?>([^<]*)<\/f>/.exec(body)?.[1];
    return f ? `=${decodeXml(f)}` : '';
  }
  const value = decodeXml(v);
  if (type === 's') return shared[Number(value)] ?? '';
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  // "str" is a formula's text result, "e" an error such as #DIV/0!, "n" or none a number.
  return value;
}

/** One sheet's rows as lines, cells joined by `CELL_JOIN`, empty cells kept so columns line up. */
function rowsOf(xml: string, shared: readonly string[], room: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (const [, row] of elements(xml, 'row')) {
    if (out.length >= MAX_ROWS || used >= room) break;
    const cells: string[] = [];
    for (const [open, body] of elements(row, 'c')) {
      const at = columnOf(attr(open, 'r')) ?? cells.length;
      if (at >= MAX_COLUMNS) break;
      const text = cellText(open, body, shared).replace(/\s+/g, ' ').trim();
      if (!text) continue;
      while (cells.length < at) cells.push('');
      cells[at] = text;
    }
    if (!cells.length) continue;
    const line = cells.join(CELL_JOIN).trim();
    out.push(line);
    used += line.length + 1;
  }
  return out;
}

/**
 * The text of one workbook's bytes: for each sheet, a line "Sheet: <name>", then its rows.
 * At most `cap` characters, read sheet by sheet; empty when it is no workbook. A damaged packed
 * part is a rejection, which `extractText` turns into null.
 */
export async function xlsxText(zip: Buffer, cap: number): Promise<string> {
  const sheets = await sheetsOf(zip);
  if (!sheets.length) return '';
  const shared = await sharedStrings(zip);
  const out: string[] = [];
  let used = 0;
  for (const s of sheets) {
    if (used >= cap) break;
    const rows = rowsOf(await zipPart(zip, s.part), shared, cap - used);
    const head = `Sheet: ${s.name}`;
    out.push(head, ...(rows.length ? rows : ['(empty)']));
    used += head.length + rows.reduce((n, r) => n + r.length + 1, 0) + 1;
  }
  return out.join('\n');
}
