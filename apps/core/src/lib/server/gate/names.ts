// How an exit speaks of a person. 'as-noted' sends names as noted. 'labels' and
// 'labels-everywhere' say a People-page role ("your partner"), the name with "Let my AI know their
// names" on, an organisation's own name (an entity stored as kind `org`), else a stable "contact
// N". A name is found only where it is written exactly as stored, capital included: "will" and
// "mark" are words, "Will" and "Mark" are the people. A name Uuli never noted leaves as written.
// docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md
import { breathe, memory } from '@uuli/memory';
import { ownerNames } from '../owner.ts';
import { nameSpeaker, readPeople } from '../people.ts';
import { listRows } from '../truth/list.ts';
import type { ExitPolicy } from './types.ts';

/** The setting that keeps each person's contact number, by their name lower-cased. */
const PERSON_LABELS = 'person-labels';

const words = (name: string) => name.trim().split(/\s+/).filter(Boolean);

/**
 * Whether a name is an organisation's, which keeps its name: one of `orgs`, the names of the
 * entities stored as kind `org` (`orgNames`). Read from what is stored, never from the name.
 */
export function isOrganisation(name: string, orgs: ReadonlySet<string> = new Set()): boolean {
  return orgs.has(keyOf(name));
}

/** The names of the entities stored as kind `org`, lowercased. */
async function orgNames(): Promise<Set<string>> {
  const r = await (
    await memory()
  ).db.query<{ label: string }>(
    `select label from nodes where type = 'entity' and facts->>'kind' = 'org'`
  );
  return new Set(r.rows.map((x) => keyOf(x.label)));
}

const keyOf = (name: string) => words(name).join(' ').toLowerCase();

// Numbers are given out in this process, so two open gates never share one; each is saved in turn
// and a stored number wins.
const g = globalThis as unknown as {
  uuliPersonLabels?: { book: Map<string, number>; saving: Promise<unknown> };
};

async function labelBook() {
  g.uuliPersonLabels ??= { book: new Map(), saving: Promise.resolve() };
  const shared = g.uuliPersonLabels;
  const stored = (await (await memory()).getSetting<Record<string, number>>(PERSON_LABELS)) ?? {};
  for (const [key, n] of Object.entries(stored)) if (typeof n === 'number') shared.book.set(key, n);
  return shared;
}

/**
 * Who each contact label stands for ("contact 5" to "Matt"), for the user's own screen only: What
 * matters shows what their AI hears with the names put back.
 */
export async function contactNames(): Promise<Record<string, string>> {
  const { book } = await labelBook();
  return Object.fromEntries([...book].map(([key, n]) => [`contact ${n}`, capName(key)]));
}

/** A name kept lower-cased, as it is written: "sam o'neill" to "Sam O'Neill". */
const capName = (key: string) =>
  key.replace(/(^|[\s'-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());

/** A contact label as the AI writes it, at the start of a sentence too. */
const CONTACT_LABEL = /(?<![\p{L}\p{N}])[Cc]ontact (\d+)(?!\p{N})/gu;

/**
 * What the AI wrote for the user's own screen (the reveal, the Mirror), with each "contact N" as
 * the name it stands for. Every string inside is mapped; a number never given out stays.
 */
export function withContactNames<T>(
  value: T,
  names: Record<string, string>,
  counted?: (restored: boolean) => void
): T {
  const map = (v: unknown): unknown =>
    typeof v === 'string'
      ? v.replace(CONTACT_LABEL, (label, n: string) => {
          const name = names[`contact ${n}`];
          counted?.(name !== undefined);
          return name ?? label;
        })
      : Array.isArray(v)
        ? v.map(map)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)]))
          : v;
  return map(value) as T;
}

export interface Namer {
  /** The label this exit speaks for one person. */
  name(person: string): string;
  /**
   * The text with each marked person, and each known name of two or more words, as its label;
   * with 'labels-everywhere', each known person's first name alone too, never the user's own.
   */
  rename(text: string, people?: string[]): string;
  /** Resolves once every number given out is saved. */
  saved(): Promise<unknown>;
}

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** Any of the names as a whole word or phrase: no letter or digit right before or after it. */
const wholeName = (names: string[], flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escape).join('|')})(?![\\p{L}\\p{N}])`, flags);

/**
 * Every noted name of two or more words (list items, moments, people, the People page): the
 * backstop for text no source marked, such as a name the user typed into their own item.
 */
async function knownFullNames(orgs: ReadonlySet<string>): Promise<string[]> {
  const mem = await memory();
  const [r, items, people] = await Promise.all([
    mem.db.query<{ name: string }>(
      `select who as name from moments where who is not null
       union select label from nodes where type = 'entity' and facts->>'kind' = 'person'`
    ),
    // Who the list's items are with, as the truth layer holds the list.
    listRows({ status: 'all' }).catch(() => []),
    readPeople().catch(() => [])
  ]);
  const noted = [
    ...r.rows.map((x) => x.name),
    ...items.flatMap((k) => (k.who ? [k.who] : [])),
    ...people.map((p) => p.name)
  ];
  const full = new Set<string>();
  for (const [i, name] of noted.entries()) {
    if (i % 1024 === 0) await breathe();
    const parts = words(name);
    if (parts.length < 2) continue;
    const joined = parts.join(' ');
    if (!orgs.has(joined.toLowerCase())) full.add(joined);
  }
  return [...full];
}

/** The namer for one gate, read when the gate opens. */
export async function openNamer(names: ExitPolicy['names'], forReveal = false): Promise<Namer> {
  if (names === 'as-noted')
    return { name: (person) => person, rename: (text) => text, saved: async () => {} };
  const firstNames = names === 'labels-everywhere';
  const orgs = await orgNames().catch(() => new Set<string>());
  const [speak, shared, full, mine] = await Promise.all([
    nameSpeaker(forReveal ? contact : undefined),
    labelBook(),
    knownFullNames(orgs),
    firstNames ? ownerNames() : []
  ]);

  function contact(person: string): string {
    const key = keyOf(person);
    let n = shared.book.get(key);
    if (n === undefined) {
      n = Math.max(0, ...shared.book.values()) + 1;
      shared.book.set(key, n);
      const fields = { [key]: n };
      // A failed save keeps the number for this process; the next save tries again.
      shared.saving = shared.saving
        .then(async () => (await memory()).mergeSetting(PERSON_LABELS, fields))
        .catch((e) => console.error(`uuli: a contact number was not saved: ${String(e)}`));
    }
    return `contact ${n}`;
  }

  const name = (person: string) =>
    speak(person) ?? (isOrganisation(person, orgs) ? person.trim() : contact(person));

  // The backstop: each known full name, and on the MCP server each first name, never the user's
  // own (that is the user, not a contact who shares it). Each is kept as it is written, and found
  // only so: a lower-case "may" or "sam ruiz" goes through as written.
  const own = new Set(mine.map((n) => n.toLowerCase()));
  const known = new Set<string>();
  const byFirst = new Map<string, Map<string, string>>();
  const lengths = new Set<number>();
  const add = (written: string) => {
    known.add(written);
    lengths.add(written.length);
  };
  // A full name with a contact number is a known person too: the reveal names them on the user's
  // screen. Only the whole name: a first name alone goes only for the people noted now.
  let i = 0;
  for (const key of shared.book.keys()) {
    if (i++ % 1024 === 0) await breathe();
    if (words(key).length >= 2 && !isOrganisation(key, orgs)) add(capName(key));
  }
  for (const [i, n] of full.entries()) {
    if (i % 1024 === 0) await breathe();
    add(n);
    if (!firstNames) continue;
    const first = words(n)[0];
    if (own.has(first.toLowerCase())) continue;
    add(first);
    // Count the same full name only once without walking every person sharing this first name.
    const people = byFirst.get(first) ?? new Map<string, string>();
    const key = n.toLowerCase();
    if (!people.has(key)) people.set(key, n);
    byFirst.set(first, people);
  }
  // Longest first, so "Sam Raman Jones" goes before "Sam Raman", and a full name before its first.
  const longestFirst = [...lengths].sort((a, b) => b - a);
  /** Whether this exit says the person's name: their label holds it, as it does with names on. */
  const asWritten = (person: string) => {
    const said = speak(person);
    return said !== undefined && wholeName([person], 'iu').test(said);
  };

  /** A backstop match as it leaves. A first name is never widened to the full name. */
  function backstopName(found: string): string {
    const people = byFirst.get(found);
    if (!people) return name(found);
    for (const person of people.values())
      if (!asWritten(person)) return people.size > 1 ? 'someone' : name(person);
    return found;
  }

  function rename(text: string, people: string[] = []): string {
    // A marked person matches in their own spelling and case, as every name does. Unmarked
    // one-word names are found only on the MCP server. A first name two people share goes as
    // "someone".
    let out = text;
    for (const p of [...people].sort((a, b) => b.length - a.length)) {
      if (p.trim()) out = out.replace(wholeName([p.trim()], 'gu'), () => name(p));
    }
    if (!known.size) return out;

    // Look up whole phrases in this line. Compiling every contact into one alternation can
    // hold the server for the entire first replacement. Match as written, left to right,
    // never searching the replacement itself. Known names have no surrounding whitespace.
    let result = '';
    let after = 0;
    for (const { index } of out.matchAll(/(?<![\p{L}\p{N}])(?=\S)/gu)) {
      if (index < after) continue;
      for (const length of longestFirst) {
        const end = index + length;
        if (end > out.length) continue;
        const found = out.slice(index, end);
        if (!known.has(found) || /^[\p{L}\p{N}]/u.test(out.slice(end))) continue;
        result += out.slice(after, index) + backstopName(found);
        after = end;
        break;
      }
    }
    return result + out.slice(after);
  }

  return { name, rename, saved: () => shared.saving };
}
