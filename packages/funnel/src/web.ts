// Web pages: a page's full address as Uuli keeps it, and a page's HTML as readable text.
// Decision: docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md.
//
// An address keeps its host, path and query. A query part whose name says it is a key, a code or a
// sign-in, or whose value looks like one, is dropped; so are a login in the address and anything
// after "#". A path cut at its first piece that looks like a token. Nothing here reads the network.
import { looksLikeOneTimeCode, looksSecret } from './util/secrets.ts';

import { namesSecret } from './guard.ts';

/** The longest address kept. A longer one loses its query, then is not kept. */
export const ADDRESS_CHARS = 600;

/** Query names that carry a key, a code, a sign-in or a signature, as words inside the name. */
const SECRET_NAME =
  /(^|[^a-z])(token|tokens|key|keys|apikey|code|codes|auth|oauth|authorization|session|sessionid|sid|sig|signature|password|passwd|pwd|pass|passcode|secret|otp|nonce|ticket|jwt|credential|credentials|state|hash|hmac|login|magic)($|[^a-z])/i;
/** The same words run into the name, as "accessToken" or "x-amz-signature". */
const SECRET_PART = /token|secret|passw|signature|session|apikey|auth|credential/i;

/** Ad and mail tracking parts: they say nothing of the page and can tell who clicked. */
const TRACKING = /^(utm|fbclid$|gclid$|dclid$|msclkid$|mc_eid$|igshid$|_hsenc$|_hsmi$)/i;

/** Whether a query part (its name and value) is one Uuli never keeps. */
function secretParam(name: string, value: string): boolean {
  const n = name.replace(/([a-z])([A-Z])/g, '$1_$2');
  if (TRACKING.test(name) || SECRET_NAME.test(n) || SECRET_PART.test(name)) return true;
  return namesSecret(value) || looksLikeOneTimeCode(value);
}

/**
 * A page's address as Uuli keeps it, or null for one that is not a web page (or that cannot be
 * kept whole). http and https only.
 */
export function pageAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  url.username = '';
  url.password = '';
  url.hash = '';
  // A path piece that looks like a token (a reset or a magic link) or names a credential ends the
  // path there. Each piece is judged alone: a whole path reads as one long random run.
  const pieces = url.pathname.split('/');
  const cut = pieces.findIndex((p, i) => i > 0 && p && namesSecret(safeDecode(p)));
  if (cut > 0) {
    url.pathname = pieces.slice(0, cut).join('/') || '/';
    url.search = '';
  }
  const kept = new URLSearchParams();
  for (const [name, value] of url.searchParams)
    if (!secretParam(name, value)) kept.append(name, value);
  url.search = kept.size ? `?${kept.toString()}` : '';
  let out = url.toString();
  if (out.length > ADDRESS_CHARS) {
    url.search = '';
    out = url.toString();
  }
  return out.length > ADDRESS_CHARS ? null : out;
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A page's text: its title and its readable lines (headings, paragraphs, list items, rows). */
export interface PageText {
  title: string;
  /** One line per block: "# " for a heading, "- " for a list item, cells joined by " | ". */
  lines: string[];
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
  pound: '£',
  euro: '€',
  yen: '¥',
  cent: '¢',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  times: '×',
  middot: '·',
  bull: '•',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“'
};

/** HTML entities as the letters they stand for. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Elements whose content is never text a person reads. */
const UNSEEN =
  /<(script|style|noscript|template|svg|canvas|iframe|object|head|select|button|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const BLOCK =
  /<\/?(p|div|section|article|main|header|footer|aside|nav|blockquote|pre|address|figure|figcaption|dl|dt|dd|ul|ol|table|thead|tbody|tfoot|hr|br|details|summary)\b[^>]*>/gi;

/**
 * A page's HTML as readable text, never run: scripts, styles, forms and hidden parts go; headings,
 * paragraphs, list items and table rows each become one line.
 */
export function pageText(html: string): PageText {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  const title = tidy(decodeEntities((titleMatch?.[1] ?? '').replace(/<[^>]*>/g, ' ')));
  let body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ');
  for (let prev = ''; prev !== body;) {
    prev = body;
    body = body.replace(UNSEEN, '\n');
  }
  body = body
    // Anything marked hidden stays unread: it is not on the page a person sees.
    .replace(/<([a-z0-9]+)\b[^>]*\b(hidden|aria-hidden="true")[^>]*>[\s\S]*?<\/\1\s*>/gi, '\n')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, _l, t: string) => `\n# ${t}\n`)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<tr\b[^>]*>/gi, '\n')
    .replace(/<\/tr\s*>/gi, '\n')
    .replace(/<\/?(td|th)\b[^>]*>/gi, '\u0002')
    .replace(BLOCK, '\n')
    .replace(/<[^>]*>/g, '');
  const lines: string[] = [];
  for (const raw of decodeEntities(body).split('\n')) {
    let line = raw;
    if (line.includes('\u0002')) line = line.split('\u0002').map(tidy).filter(Boolean).join(' | ');
    line = tidy(line);
    if (!line || line === '#' || line === '-') continue;
    lines.push(line);
  }
  return { title, lines };
}

const tidy = (s: string): string => s.replace(/[\s ]+/g, ' ').trim();
