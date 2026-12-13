// People: the people named in Photos, read from its database (needs Full Disk Access). Only who
// is in which photo, when, the face's place for a crop, and who appears together. Never Photos'
// age or gender guesses, never face recognition of our own, never a face sent anywhere. Who a
// person is to the user lives in one place, the person's relation slot: the People page writes it
// here (`savePeopleSettings`), and every reader asks it (`roles`, through `truth/relation.ts`)
// (docs/decisions/2026-12-09_who-someone-is-lives-in-one-place.md).
import { cachedPreview, keepPreview, previewGeneration } from './face-cache.ts';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { NO_HOME, readHome } from './homes.ts';
import { join } from 'node:path';
import { dayOf, type Day, type RelationKind } from '@uuli/contract';
import { identityKey } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { available, run as runFile } from '@uuli/platform';
import type { Gate } from './gate/index.ts';
import type { OutboundLine } from './gate/types.ts';
import { nameMatcher } from './life/match-names.ts';
import { openRoles, writeRelations, type Roles } from './truth/relation.ts';

// The Photos library of the home Uuli reads (homes.ts): none in a scratch copy.
const READ_HOME = readHome();
const LIBRARY = join(READ_HOME ?? NO_HOME, 'Pictures', 'Photos Library.photoslibrary');
const DB = join(LIBRARY, 'database', 'Photos.sqlite');
/** Photos counts time in seconds since 2001-01-01. */
const APPLE_EPOCH = 978307200;

export const RELATIONSHIPS = [
  // The owner themselves, shown once in the centre and left out of their own sphere.
  'me',
  'partner',
  'child',
  'parent',
  'sibling',
  'family',
  'friend',
  'colleague',
  'pet',
  'other'
] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

export interface Person {
  id: string;
  name: string;
  photos: number;
  first: string | null;
  last: string | null;
  /** The people they appear with most, by shared photos. */
  together: { id: string; photos: number }[];
  relationship?: Relationship;
  note?: string;
}

/** What the person told Uuli about each of their people. */
export interface PeopleSettings {
  about: Record<string, { relationship?: Relationship; note?: string }>;
  /** Whether names may reach your AI (the reveal and connected clients). On unless turned off. */
  shareNames: boolean;
}

export async function photosAllowed() {
  return (await (await memory()).getSetting<{ photos?: boolean }>('access'))?.photos === true;
}

/** Rows from the Photos database; null when it cannot be read, or Photos is not on this system. */
async function sql(query: string): Promise<string[][] | null> {
  if (!available('people') || !(await photosAllowed())) return null;
  const r = await runFile(
    '/usr/bin/sqlite3',
    ['-separator', '\t', `file:${DB}?immutable=1`, query],
    {
      timeoutMs: 15000,
      maxBuffer: 16 * 1024 * 1024,
      killSignal: 'SIGTERM'
    }
  );
  if (!r.ok) return null;
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'));
}

export async function peopleAccess(): Promise<'ok' | 'no-library' | 'no-access' | 'off'> {
  if (!(await photosAllowed())) return 'off';
  if (!existsSync(LIBRARY)) return 'no-library';
  return (await sql('select 1;')) ? 'ok' : 'no-access';
}

/** The named people, strongest first, with who they appear with. */
export async function readPeople(): Promise<Person[]> {
  const rows = await sql(`
    select p.ZPERSONUUID, p.ZFULLNAME, count(distinct f.ZASSETFORFACE),
           min(a.ZDATECREATED), max(a.ZDATECREATED)
    from ZPERSON p
    join ZDETECTEDFACE f on f.ZPERSONFORFACE = p.Z_PK
    join ZASSET a on a.Z_PK = f.ZASSETFORFACE and a.ZTRASHEDSTATE = 0
    where p.ZFULLNAME is not null and p.ZFULLNAME <> ''
    group by p.Z_PK order by 3 desc;`);
  if (!rows) return [];
  const pairs = await sql(`
    select a.ZPERSONUUID, b.ZPERSONUUID, count(distinct fa.ZASSETFORFACE)
    from ZDETECTEDFACE fa
    join ZDETECTEDFACE fb on fb.ZASSETFORFACE = fa.ZASSETFORFACE and fb.ZPERSONFORFACE <> fa.ZPERSONFORFACE
    join ZPERSON a on a.Z_PK = fa.ZPERSONFORFACE and a.ZFULLNAME <> ''
    join ZPERSON b on b.Z_PK = fb.ZPERSONFORFACE and b.ZFULLNAME <> ''
    group by 1, 2;`);
  const together = new Map<string, { id: string; photos: number }[]>();
  for (const [a, b, n] of pairs ?? []) {
    const list = together.get(a) ?? [];
    list.push({ id: b, photos: Number(n) });
    together.set(a, list);
  }
  const settings = await peopleSettings();
  const day = (s: string): Day | null => {
    const at = new Date((Number(s) + APPLE_EPOCH) * 1000);
    return s && Number.isFinite(at.getTime()) ? dayOf(at) : null;
  };
  if (!(await photosAllowed())) return [];
  return rows.map(([id, name, photos, first, last]) => ({
    id,
    name,
    photos: Number(photos),
    first: day(first),
    last: day(last),
    together: (together.get(id) ?? []).sort((x, y) => y.photos - x.photos).slice(0, 5),
    relationship: settings.about[id]?.relationship,
    note: settings.about[id]?.note
  }));
}

export async function peopleSettings(): Promise<PeopleSettings> {
  const s = await (await memory()).getSetting<PeopleSettings>('people');
  return { about: s?.about ?? {}, shareNames: s?.shareNames ?? true };
}

/**
 * Saves what the user set on the People page, and writes each person's relation slot from it, so
 * every reader reads the page's word in the one place. "me" is who the user is, not a relation.
 */
export async function savePeopleSettings(next: PeopleSettings): Promise<void> {
  await (await memory()).setSetting('people', next);
  await pageToSlot(next);
}

const g = globalThis as unknown as {
  uuliPageInSlot?: Promise<void>;
  uuliPeopleSave?: Promise<unknown>;
};

/**
 * Reads the People page's setting, changes it and saves it, one change at a time. Each change
 * reads what the one before it saved, so two presses at once (a relationship and a note, or two
 * people) both stay.
 */
export function changePeopleSettings<T>(change: (settings: PeopleSettings) => T): Promise<T> {
  const job = async () => {
    const settings = await peopleSettings();
    const result = change(settings);
    await savePeopleSettings(settings);
    return result;
  };
  const next = (g.uuliPeopleSave ?? Promise.resolve()).then(job, job);
  g.uuliPeopleSave = next.catch(() => {});
  return next;
}

/**
 * The People page's relationships as relation-slot writes, one action. Each Photos person with a
 * relationship writes it; one without takes the page's word away. The same word again changes
 * nothing, so this is safe to run on every save and once when the app first reads roles.
 */
async function pageToSlot(settings?: PeopleSettings): Promise<void> {
  const about = (settings ?? (await peopleSettings())).about;
  const people = await readPeople().catch(() => [] as Person[]);
  await writeRelations(
    people.map((p) => {
      const set = about[p.id]?.relationship;
      return { who: p.name, relation: set && set !== 'me' ? set : null, from: 'people-page' };
    })
  );
}

// Through the platform's runner, which never starts a Mac path on Windows.
async function run(cmd: string, args: string[]): Promise<string | null> {
  const r = await runFile(cmd, args, {
    timeoutMs: 10000,
    maxBuffer: 1024 * 1024,
    killSignal: 'SIGTERM'
  });
  return r.ok ? r.stdout : null;
}

/**
 * A square crop of the person's key face (the one Photos shows), from the original rendered
 * upright by Quick Look, else the largest local preview. Cached in UULI_HOME/faces. Null when no
 * copy of the photo is on this Mac.
 */
export async function faceImage(id: string): Promise<Buffer | null> {
  if (!(await photosAllowed()) || !/^[0-9A-F-]{36}$/i.test(id)) return null;
  const started = previewGeneration();
  const cached = cachedPreview(id);
  if (cached) return cached;
  const rows = await sql(`
    select a.ZUUID, a.ZDIRECTORY, a.ZFILENAME, f.ZCENTERX, f.ZCENTERY, f.ZSIZE
    from ZPERSON p join ZDETECTEDFACE f on f.Z_PK = p.ZKEYFACE
    join ZASSET a on a.Z_PK = f.ZASSETFORFACE
    where p.ZPERSONUUID = '${id}';`);
  const row = rows?.[0];
  if (!row) return null;
  const [uuid, directory, filename, cx, cy, size] = row;
  const scratch = mkdtempSync(join(tmpdir(), 'uuli-face-'));
  try {
    // The original, rendered upright (rotation applied) at up to 2048 px by Quick Look.
    let source: string | null = null;
    const original = join(LIBRARY, 'originals', directory, filename);
    if (existsSync(original)) {
      await run('/usr/bin/qlmanage', ['-t', '-s', '2048', '-o', scratch, original]);
      const rendered = join(scratch, `${filename}.png`);
      if (existsSync(rendered)) source = rendered;
    }
    // Else the largest preview the library keeps on this Mac (already upright).
    source ??=
      [
        join(LIBRARY, 'resources/derivatives', uuid[0], `${uuid}_1_105_c.jpeg`),
        join(LIBRARY, 'resources/derivatives', uuid[0], `${uuid}_1_102_o.jpeg`),
        join(LIBRARY, 'resources/derivatives/masters', uuid[0], `${uuid}_4_5005_c.jpeg`)
      ].find((c) => existsSync(c)) ?? null;
    if (!source) return null;
    const dims = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', source]);
    const w = Number(dims?.match(/pixelWidth: (\d+)/)?.[1]);
    const h = Number(dims?.match(/pixelHeight: (\d+)/)?.[1]);
    if (!w || !h) return null;
    // Photos stores the face centre as 0..1 from the bottom-left, and its size against the
    // shorter side. The crop is a square around it with room for hair and chin.
    const side = Math.min(Math.round(Number(size) * Math.min(w, h) * 1.9), w, h);
    const x = Math.round(Number(cx) * w - side / 2);
    const y = Math.round((1 - Number(cy)) * h - side / 2);
    const left = Math.max(0, Math.min(w - side, x));
    const top = Math.max(0, Math.min(h - side, y));
    // Crop, then resize, as two steps: given both at once, sips shrinks before it crops.
    const cropped = join(scratch, 'crop.png');
    const out = join(scratch, 'face.jpg');
    const cut = await run('/usr/bin/sips', [
      '-c',
      String(side),
      String(side),
      '--cropOffset',
      String(top),
      String(left),
      source,
      '--out',
      cropped
    ]);
    const ok =
      cut &&
      (await run('/usr/bin/sips', ['-Z', '256', '-s', 'format', 'jpeg', cropped, '--out', out]));
    if (!ok || !existsSync(out) || !(await photosAllowed())) return null;
    const bytes = readFileSync(out);
    return keepPreview(id, bytes, started) ? bytes : null;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A sentence per People-page person for the AI and the MCP server: their role from the relation
 * slot (`roles`), names only if allowed. The note is the user's own words, so each line is judged
 * on its way out like any line of memory.
 */
async function personLines(revealGate?: Gate): Promise<OutboundLine[]> {
  const settings = await peopleSettings();
  const [people, roleOf] = await Promise.all([readPeople(), roles()]);
  return people.flatMap((p) => {
    const role = roleOf(p.name);
    if (role.me || !role.is) return [];
    const who = revealGate
      ? revealGate.name(p.name)
      : settings.shareNames
        ? `${p.name} (your ${role.is})`
        : `your ${role.is}`;
    const span = p.first && p.last ? `, ${p.first.slice(0, 4)} to ${p.last.slice(0, 4)}` : '';
    return [
      { text: `- ${who}: in ${p.photos} of your photos${span}${p.note ? `. ${p.note}` : ''}` }
    ];
  });
}

/** The people's lines an exit may send, each passed through its gate. */
export async function sphereLines(gate: Gate): Promise<string[]> {
  return (await gate.keep(await personLines(gate.exit === 'reveal' ? gate : undefined))).map(
    (l) => l.text
  );
}

/** What a person is to the user, for one name, as the relation slot holds it. */
export interface Role {
  /** Several distinct people have this exact name. */
  ambiguous?: true;
  /** The role to name them by ("cousin"). */
  is?: string;
  /** The person is the user themselves (the People page's "me"). */
  me?: true;
  /** Their People-page name, when a People-page person is them. */
  name?: string;
  /** The People page and what they told Uuli disagree: no role is named, and Uuli asks. */
  unsure?: true;
  /** The People page's kind of the role, when the relation slot keeps one. */
  kind?: RelationKind;
}

/** A read that names no one, for when the slot cannot be read. */
const NO_ROLES: Roles = {
  of: (subject) => ({ subject: subject as `e:${string}`, is: null, unsure: false, from: null }),
  byName: () => undefined
};

/**
 * Who each name is to the user. A name is tied to a person only by the one matcher
 * (`nameMatcher`), and their role is the relation slot's (`openRoles`): what they told Uuli and the
 * People page first, neither when those disagree, then the reveal's reading. The People page's
 * "me" is the user. Never throws: no Photos access means no People page.
 */
export async function roles(): Promise<(name: string) => Role> {
  // Once a run: a People page saved before the slot existed is written to it.
  await (g.uuliPageInSlot ??= pageToSlot().catch((e: unknown) => {
    console.error("uuli: the People page's relationships were not written to the slot", e);
  }));
  const [people, held] = await Promise.all([
    readPeople().catch(() => [] as Person[]),
    openRoles().catch((e: unknown) => {
      console.error('uuli: who your people are could not be read', e);
      return NO_ROLES;
    })
  ]);
  const onPage = nameMatcher(people.map((p) => ({ name: p.name, value: p })));
  return (name) => {
    if (held.ambiguous?.(name)) return { ambiguous: true };
    const page = onPage(name);
    const named = page ? { name: page.name } : {};
    if (page?.relationship === 'me') return { me: true, ...named };
    const role = held.byName(name);
    if (role?.unsure) return { unsure: true, ...named };
    return role?.is ? { is: role.is, ...(role.kind ? { kind: role.kind } : {}), ...named } : named;
  };
}

/** A role as the People page's kind, for What matters, when the relation slot keeps one. */
export const roleKind = (role: Role): RelationKind | undefined => role.kind;

/**
 * How to speak of a person named in Messages or the calendar: their role by the order of trust
 * (`roles`), their name only if names may go, else nothing (the gate says "contact N"). A handle
 * (a number or an address) is never a name: the gate numbers it. Never throws: no Photos access
 * means no People page.
 */
export async function nameSpeaker(
  revealNumber?: (name: string) => string
): Promise<(name: string | undefined) => string | undefined> {
  const settings = await peopleSettings().catch(
    () => ({ about: {}, shareNames: false }) as PeopleSettings
  );
  const roleOf = await roles().catch(() => (): Role => ({}));
  return (name) => {
    if (!name || identityKey(name)) return undefined;
    const r = roleOf(name);
    if (r.ambiguous) return settings.shareNames && /\S\s+\S/.test(name) ? name : 'a contact';
    if (r.me) return 'themselves';
    if (r.is) {
      const known = r.name ?? name;
      const label = settings.shareNames ? known : revealNumber?.(known);
      return label ? `${label} (your ${r.is})` : `your ${r.is}`;
    }
    return settings.shareNames ? name : undefined;
  };
}
