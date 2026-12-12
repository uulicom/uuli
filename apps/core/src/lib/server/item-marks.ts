// The marks behind "Keep private" and "Forget" on one thing (`item-privacy.ts`, which makes them):
// the setting that keeps them, and the check a later read makes so a forgotten page or site stays
// out (`openForgotten`, at the scan and the door). A mark holds no line by its words: what is kept
// from whom is a rule the user's AI applies (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
// It reads memory only, so the door imports it without the truth layer.
// docs/decisions/2026-12-07_held-never-missing.md
import { createHash } from 'node:crypto';
import type { RawItem, UuliEvent } from '@uuli/contract';
import { memory } from '@uuli/memory';

/** The setting that holds the marks. */
export const ITEM_PRIVACY = 'item-privacy';

/**
 * The words a forgotten line is replaced with. Never shown (it has no words of the user's, and its
 * `origin` keeps it out of What you told Uuli) and never said: it only stands where the line stood.
 */
export const FORGOTTEN_LINE = 'You asked Uuli to forget this.';
/** The `origin` of that claim, so readers of what the user told Uuli pass it by (`toldUuli`). */
export const FORGOTTEN_ORIGIN = 'forgotten';

export type MarkKind = 'line' | 'thing' | 'page' | 'site';

/** One thing kept private. */
export interface PrivateMark {
  id: string;
  kind: MarkKind;
  /** What it is, by id: a claim id, a Memory node id, a page's node or moment id, a site's host. */
  ref: string;
  /** How the user's own screens name it. */
  label: string;
  /** A page's or a site's host. */
  host?: string;
  /** A line's handle, so a row named by it (What you told Uuli) finds its mark. */
  handle?: string;
  at: string;
}

export interface Stored {
  private: PrivateMark[];
  /** Hashes of what was forgotten (`forgetKeys`): a site, a page's address, a page's title. */
  forgotten: string[];
}

/** Words as a forgotten title is hashed: one case, one kind of quote, single spaces. */
export function fold(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A title as its forgotten hash keeps it: folded, without the stop that ends a sentence. */
export function phrase(text: string): string {
  return fold(text).replace(/[.!?;:,]+$/, '');
}

/** A site's host as kept: lowercase, no `www.`; null for what is not one. */
export function hostOf(value: string | null | undefined): string | null {
  if (!value) return null;
  let host = value.trim().toLowerCase();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) host = new URL(host).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/** True when `host` is `site` or one of its subdomains. */
export function onSite(host: string | null | undefined, site: string): boolean {
  const h = hostOf(host);
  return !!h && (h === site || h.endsWith(`.${site}`));
}

/** A page's address without its fragment, for the forgotten hash. */
export function pageAddress(url: string): string | null {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

/** A short hash: what a forgotten thing leaves behind, so a later read can keep it out. */
export const hashed = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 32);

/** What one page or site is, for the forgotten check. */
export interface WebThing {
  host?: string | null;
  url?: string | null;
  title?: string | null;
}

/** The hosts a check compares: the host and each site it is part of ("a.b.org", "b.org"). */
function suffixes(host: string): string[] {
  const parts = host.split('.');
  return parts.slice(0, -1).map((_, i) => parts.slice(i).join('.'));
}

/** The hashes a web thing is checked against. */
function checkKeys(t: WebThing): string[] {
  const host = hostOf(t.host) ?? hostOf(t.url);
  const keys: string[] = [];
  const address = t.url ? pageAddress(t.url) : null;
  if (address) keys.push(hashed(`url:${address}`));
  if (host) {
    for (const s of suffixes(host)) keys.push(hashed(`site:${s}`));
    const title = t.title ? phrase(t.title) : '';
    if (title) for (const s of suffixes(host)) keys.push(hashed(`page:${s}|${title}`));
  }
  return keys;
}

/** True when a web thing was forgotten, by the hashes kept. Pure. */
export function forgottenIn(kept: ReadonlySet<string>, t: WebThing): boolean {
  return kept.size > 0 && checkKeys(t).some((k) => kept.has(k));
}

/** The web thing a scanned item is: a page, a site, or none. */
export function webOfItem(
  item: Pick<RawItem, 'kind' | 'key' | 'label' | 'facts'>
): WebThing | null {
  const f = item.facts ?? {};
  if (item.kind === 'domain' || item.kind === 'download-site') return { host: item.key };
  if (item.kind === 'page')
    return {
      host: typeof f.site === 'string' ? f.site : null,
      url: typeof f.url === 'string' ? f.url : null,
      title: item.label
    };
  return null;
}

/** The web thing a logged event is: a visit, or a scanned page or site. */
export function webOfEvent(e: Pick<UuliEvent, 'kind' | 'handles' | 'body'>): WebThing | null {
  if (e.kind === 'visit') {
    const title = typeof e.body.title === 'string' ? e.body.title : null;
    const host = typeof e.body.host === 'string' ? e.body.host : (e.handles[0] ?? null);
    return { host, title };
  }
  const item = e.body.item;
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const i = item as Record<string, unknown>;
    if (typeof i.kind === 'string' && typeof i.key === 'string')
      return webOfItem({
        kind: i.kind,
        key: i.key,
        label: typeof i.label === 'string' ? i.label : '',
        facts: (i.facts ?? {}) as RawItem['facts']
      });
  }
  return null;
}

export async function stored(): Promise<Stored> {
  const v = await (await memory()).getSetting<Partial<Stored>>(ITEM_PRIVACY);
  return { private: v?.private ?? [], forgotten: v?.forgotten ?? [] };
}

export async function save(next: Stored): Promise<void> {
  await (await memory()).setSetting(ITEM_PRIVACY, next);
}

/** The marks the user's own screens show, newest first. */
export async function privateMarks(): Promise<PrivateMark[]> {
  return [...(await stored()).private].reverse();
}

/** A check for things forgotten, read once: hand it to the scan and the door. */
export async function openForgotten(): Promise<(t: WebThing) => boolean> {
  const kept = new Set((await stored()).forgotten);
  return (t) => forgottenIn(kept, t);
}

/** The scan's items less the pages and sites the user forgot. */
export async function withoutForgotten(items: RawItem[]): Promise<RawItem[]> {
  const gone = await openForgotten();
  return items.filter((i) => {
    const web = webOfItem(i);
    return !web || !gone(web);
  });
}
