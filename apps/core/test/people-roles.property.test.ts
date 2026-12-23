// Who someone is lives in one place (docs/decisions/2026-12-09_who-someone-is-lives-in-one-place.md).
// Generated runs write relations from every source (what the user told Uuli, the People page, the
// reveal's reading) in random order, then ask every reader. Properties:
// - every reader names the same role for each person: the slot (`roleOf`), the namer (`roles`,
//   `nameSpeaker`), Memory's card (`heldRelations`), the People page's lines (`sphereLines`), the
//   reveal and the MCP server (their gates' names) and the cues;
// - the user's newest word wins, from each of their two sources;
// - the People page against a told word of another kind gives "unsure" everywhere;
// - the reveal's reading counts only when the user said nothing.
// Every name, word and line is invented. A seeded generator: the same runs every time.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { PassageInput } from '@uuli/memory';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('people-roles', { scan: true, closeMemory: true });

interface Someone {
  name: string;
  first: string;
  /** Their Photos id, when they are on the People page. */
  photos?: string;
  node: `e:${string}`;
}

const PEOPLE: Someone[] = [
  { name: 'Nell Ward', first: 'Nell', photos: 'p-nell', node: 'e:p-nell0000001' },
  { name: 'Theo Lund', first: 'Theo', photos: 'p-theo', node: 'e:p-theo0000002' },
  { name: 'Ines Paz', first: 'Ines', photos: 'p-ines', node: 'e:p-ines0000003' },
  { name: 'Bo Kerr', first: 'Bo', node: 'e:p-bo000000004' }
];

// An invented Photos library with the People-page people in one photo.
const library = join(dir, 'home', 'Pictures', 'Photos Library.photoslibrary', 'database');
mkdirSync(library, { recursive: true });
const onPage = PEOPLE.filter((p) => p.photos);
execFileSync('/usr/bin/sqlite3', [join(library, 'Photos.sqlite')], {
  input: `create table ZPERSON (Z_PK integer, ZPERSONUUID text, ZFULLNAME text);
create table ZASSET (Z_PK integer, ZDATECREATED real, ZTRASHEDSTATE integer);
create table ZDETECTEDFACE (ZPERSONFORFACE integer, ZASSETFORFACE integer);
insert into ZPERSON values ${onPage.map((p, i) => `(${i + 1}, '${p.photos}', '${p.name}')`).join(', ')};
insert into ZASSET values (1, 700000000, 0);
insert into ZDETECTEDFACE values ${onPage.map((_, i) => `(${i + 1}, 1)`).join(', ')};`
});

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { RELATION_KINDS } = await import('@uuli/contract');
const { nameSpeaker, roles, savePeopleSettings, sphereLines } =
  await import('#lib/server/people.ts');
const { unsettledRoles } = await import('#lib/server/life/relations.ts');
const { heldRelations, keepRelations } = await import('#lib/server/reveal/relations.ts');
const { roleOf, setRelation } = await import('#lib/server/truth/slots.ts');
const { openGate } = await import('#lib/server/gate/index.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

/** A seeded generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] };
}

/** Words a person may tell Uuli, in several languages. */
const TOLD = [
  'cousin',
  'sister',
  'brother',
  'friend',
  'colleague',
  'prima',
  'frère',
  'tante',
  'boss'
];
/** The People page's own words. */
const PAGE = ['partner', 'sibling', 'family', 'friend', 'colleague', 'parent', 'child'] as const;
/** What a reveal may read from someone's words. */
const READ = ['son', 'nephew', 'mother', 'neighbour', 'flatmate'];

type Step =
  | { from: 'told'; who: Someone; word: string; as: string; kind: string | null }
  | { from: 'people-page'; who: Someone; word: (typeof PAGE)[number] | null }
  | { from: 'reveal'; who: Someone; word: string };

/** The rule, written plainly, to check the code against. */
function expected(steps: Step[]) {
  const out = new Map<string, { is: string | null; unsure: boolean }>();
  for (const p of PEOPLE) {
    let told: string | null = null;
    let kind: string | null = null;
    let page: string | null = null;
    let read: string | null = null;
    for (const s of steps.filter((x) => x.who === p)) {
      if (s.from === 'told') [told, kind] = [s.word, s.kind];
      else if (s.from === 'people-page') page = s.word;
      // A reading is kept only while the user has said nothing about the person.
      else if (told === null && page === null) read = s.word;
    }
    // The kind the telling carries decides, never its word; with no kind, the words themselves.
    if (told && page && (kind ?? told) !== page) out.set(p.name, { is: null, unsure: true });
    else out.set(p.name, { is: told ?? page ?? read, unsure: false });
  }
  return out;
}

let n = 0;
/** One line of a one-to-one chat with them, so the cues and the chat names know them. */
const line = (p: Someone): PassageInput => {
  const id = `imessage:${7000 + ++n}`;
  return {
    id: `msg:${id}`,
    source: 'messages',
    kind: 'message',
    item: `messages:${id}`,
    title: `Messages, with ${p.name}`,
    text: 'See you at the pier',
    at: new Date(Date.now() - 86_400_000).toISOString(),
    from_me: false,
    who: p.name,
    conversation: `+1555010${String(PEOPLE.indexOf(p)).padStart(4, '0')}`,
    app: 'Messages'
  };
};

async function reset() {
  const mem = await memory();
  await mem.mergeSetting('access', { photos: true });
  await mem.db.query('delete from claim_links');
  await mem.db.query('delete from claims');
  await mem.db.query('delete from passages');
  await mem.db.query(`delete from guardrails where id like 'g-roles-%'`);
  await mem.upsertNodes(
    PEOPLE.map((p) => ({
      id: p.node,
      type: 'entity' as const,
      label: p.name,
      facts: { kind: 'person', handles: [] }
    }))
  );
  await mem.upsertPassages(PEOPLE.map(line));
  await savePeopleSettings({ about: {}, shareNames: false });
}

async function play(steps: Step[]) {
  const about: Record<string, { relationship?: (typeof PAGE)[number] }> = {};
  for (const s of steps) {
    if (s.from === 'told')
      await setRelation({
        who: s.as,
        relation: s.word,
        from: 'told',
        words: `${s.as} is my ${s.word}`,
        ...(s.kind ? { kind: s.kind as (typeof RELATION_KINDS)[number] } : {})
      });
    else if (s.from === 'reveal')
      await keepRelations([{ persons: [s.who.node], is: s.word, said: 'see you at the pier' }]);
    else if (s.who.photos) {
      about[s.who.photos] = s.word ? { relationship: s.word } : {};
      await savePeopleSettings({ about: structuredClone(about), shareNames: false });
    }
  }
}

/** What every reader says of each person, as { is, unsure }, by reader. */
async function readers() {
  const roleByName = await roles();
  const speak = await nameSpeaker();
  const held = await heldRelations(PEOPLE.map((p) => p.node));
  const cues = await unsettledRoles();
  const chat = await openGate('chat');
  const reveal = await openGate('reveal');
  const mcp = await openGate('mcp:who_am_i');
  const sphere = await sphereLines(chat);
  const out: Record<string, Record<string, { is: string | null; unsure: boolean }>> = {};
  for (const p of PEOPLE) {
    const slot = await roleOf(p.node);
    const byName = roleByName(p.name);
    const byFirst = roleByName(p.first);
    const spoken = speak(p.name);
    const r: Record<string, { is: string | null; unsure: boolean }> = {
      slot: { is: slot.is, unsure: slot.unsure },
      roles: { is: byName.is ?? null, unsure: !!byName.unsure },
      'roles by first name': { is: byFirst.is ?? null, unsure: !!byFirst.unsure },
      namer: {
        is: spoken?.replace(/^your /, '') ?? null,
        unsure: false
      },
      'memory card': { is: held.get(p.node)?.relation ?? null, unsure: false },
      cues: { is: null, unsure: !!cues.get(p.name.toLowerCase())?.unsure },
      reveal: {
        is:
          reveal
            .name(p.name)
            .replace(/^contact \d+ \(your (.+)\)$/, '$1')
            .replace(/^contact \d+$/, '') || null,
        unsure: false
      },
      mcp: {
        is:
          mcp
            .name(p.name)
            .replace(/^your /, '')
            .replace(/^contact \d+$/, '') || null,
        unsure: false
      }
    };
    out[p.name] = r;
  }
  // The People page's lines name roles only (names are not shared): the roles, in order.
  const pageLines = sphere
    .map((l) => l.match(/^- your (.+?): in \d+ of your photos/)?.[1])
    .filter((x): x is string => !!x)
    .sort();
  return { out, pageLines };
}

/** What a reader should say, given the rule's answer: some readers name no role when unsure. */
function want(reader: string, e: { is: string | null; unsure: boolean }) {
  if (reader === 'cues') return { is: null, unsure: e.unsure };
  if (['slot', 'roles', 'roles by first name', 'chat'].includes(reader)) return e;
  return { is: e.unsure ? null : e.is, unsure: false };
}

test('generated runs: every reader names the same role, the newest word wins, and a disagreement is unsure everywhere', async () => {
  const r = rng(20261209);
  for (let run = 0; run < 24; run++) {
    await reset();
    const steps: Step[] = [];
    const count = 1 + Math.floor(r.next() * 5);
    for (let i = 0; i < count; i++) {
      const who = r.pick(PEOPLE);
      const from = r.pick(
        who.photos ? (['told', 'people-page', 'reveal'] as const) : (['told', 'reveal'] as const)
      );
      if (from === 'told')
        steps.push({
          from,
          who,
          word: r.pick(TOLD),
          as: r.pick([who.name, who.first]),
          kind: r.next() < 0.6 ? r.pick(RELATION_KINDS) : null
        });
      else if (from === 'people-page')
        steps.push({ from, who, word: r.next() < 0.2 ? null : r.pick(PAGE) });
      else steps.push({ from, who, word: r.pick(READ) });
    }
    await play(steps);
    const rule = expected(steps);
    const { out, pageLines } = await readers();
    const story = steps
      .map(
        (s) => `${s.from} ${s.who.first} ${s.word}${'kind' in s && s.kind ? ` (${s.kind})` : ''}`
      )
      .join(', ');
    for (const p of PEOPLE)
      for (const [reader, said] of Object.entries(out[p.name]))
        assert.deepEqual(
          said,
          want(reader, rule.get(p.name)!),
          `run ${run} (${story}): ${p.name} by ${reader}`
        );
    const onPageNow = onPage
      .map((p) => rule.get(p.name)!)
      .flatMap((e) => (e.is && !e.unsure ? [e.is] : []))
      .sort();
    assert.deepEqual(pageLines, onPageNow, `run ${run} (${story}): the People page's lines`);
  }
});

test('the People page against a told word of another kind is unsure, and either pick settles it', async () => {
  await reset();
  await savePeopleSettings({ about: { 'p-theo': { relationship: 'sibling' } }, shareNames: false });
  await setRelation({ who: 'Theo', relation: 'cousin', from: 'told', words: 'Theo is my cousin' });
  assert.equal((await roleOf('e:p-theo0000002')).unsure, true);
  assert.equal((await nameSpeaker())('Theo Lund'), undefined);
  // A told word with no kind is never read for one: "brother" and "sibling" differ.
  await setRelation({ who: 'Theo Lund', relation: 'brother', from: 'told' });
  assert.equal((await roleOf('e:p-theo0000002')).unsure, true);
  // The same kind, as the note tool gave it, agrees, and the told word, the more exact one, is named.
  await setRelation({ who: 'Theo Lund', relation: 'brother', from: 'told', kind: 'sibling' });
  assert.deepEqual(await roleOf('e:p-theo0000002'), {
    subject: 'e:p-theo0000002',
    is: 'brother',
    unsure: false,
    from: 'told',
    kind: 'sibling'
  });
  // The page cleared: the telling stands alone.
  await setRelation({ who: 'Theo', relation: 'cousin', from: 'told' });
  await savePeopleSettings({ about: {}, shareNames: false });
  assert.equal((await roleOf('e:p-theo0000002')).is, 'cousin');
});

test('"Rafi is my cousin" puts cousin in the slot', async () => {
  await reset();
  await setRelation({ who: 'Rafi', relation: 'cousin', from: 'told', words: "Rafi's my cousin" });
  const byName = (await roles())('Rafi');
  assert.equal(byName.is, 'cousin');
});
