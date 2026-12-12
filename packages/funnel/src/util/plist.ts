// Reads property lists. plutil turns any plist (binary or XML) into XML, and
// a small parser turns that into plain values. No app is asked anything.
import { run } from './exec.ts';

export type PlistValue =
  string | number | boolean | Date | Buffer | PlistValue[] | { [key: string]: PlistValue } | null;

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#')
      return String.fromCodePoint(
        e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      );
    return ENTITIES[e] ?? m;
  });
}

interface Token {
  close: boolean;
  self: boolean;
  name: string;
  text?: string;
}

function tokenize(xml: string): Token[] {
  const out: Token[] = [];
  const re = /<(\/?)([A-Za-z]+)[^>]*?(\/?)>|([^<]+)|<[?!][^>]*>/g;
  for (const m of xml.matchAll(re)) {
    if (m[2]) out.push({ close: m[1] === '/', self: m[3] === '/', name: m[2] });
    else if (m[4] !== undefined && m[4].trim() !== '')
      out.push({ close: false, self: false, name: '#text', text: m[4] });
  }
  return out;
}

/** Parses plutil's XML output. Unknown tags read as null. */
export function parsePlistXml(xml: string): PlistValue {
  const tokens = tokenize(xml);
  let i = 0;
  const textUntil = (name: string): string => {
    let s = '';
    while (i < tokens.length && !(tokens[i].close && tokens[i].name === name)) {
      if (tokens[i].name === '#text') s += tokens[i].text;
      i++;
    }
    i++;
    return decode(s);
  };
  const value = (): PlistValue => {
    const t = tokens[i++];
    if (!t) return null;
    if (t.name === 'plist') return value();
    if (t.self) {
      if (t.name === 'true') return true;
      if (t.name === 'false') return false;
      if (t.name === 'dict') return {};
      if (t.name === 'array') return [];
      if (t.name === 'string') return '';
      return null;
    }
    switch (t.name) {
      case 'dict': {
        const obj: { [key: string]: PlistValue } = {};
        while (i < tokens.length && !(tokens[i].close && tokens[i].name === 'dict')) {
          if (tokens[i].name !== 'key') {
            i++;
            continue;
          }
          i++;
          const key = textUntil('key');
          obj[key] = value();
        }
        i++;
        return obj;
      }
      case 'array': {
        const arr: PlistValue[] = [];
        while (i < tokens.length && !(tokens[i].close && tokens[i].name === 'array'))
          arr.push(value());
        i++;
        return arr;
      }
      case 'string':
        return textUntil('string');
      case 'integer':
      case 'real':
        return Number(textUntil(t.name));
      case 'date':
        return new Date(textUntil('date'));
      case 'data':
        return Buffer.from(textUntil('data').replace(/\s+/g, ''), 'base64');
      case 'true':
        textUntil('true');
        return true;
      case 'false':
        textUntil('false');
        return false;
      default:
        textUntil(t.name);
        return null;
    }
  };
  return value();
}

/** A plist file as values, or null when it is missing, refused or not a plist. */
export async function readPlist(path: string): Promise<PlistValue> {
  const r = await run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', path], {
    timeoutMs: 15_000
  });
  if (!r.ok) return null;
  return parsePlistXml(r.stdout);
}

export function isDict(v: PlistValue | undefined): v is { [key: string]: PlistValue } {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Date) &&
    !Buffer.isBuffer(v)
  );
}
