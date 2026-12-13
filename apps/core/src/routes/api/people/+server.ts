import { clearFacePreviews, hasPreviews } from '#lib/server/face-cache.ts';
import { json } from '@sveltejs/kit';
import { memory, type Memory, type NodeRow } from '@uuli/memory';
import { unavailable } from '@uuli/platform';
import { EXITS } from '#lib/server/gate/index.ts';
import { openNamer } from '#lib/server/gate/names.ts';
import {
  RELATIONSHIPS,
  changePeopleSettings,
  peopleAccess,
  peopleSettings,
  readPeople
} from '#lib/server/people.ts';
import { PROCESSORS } from '#lib/server/processors/index.ts';
import { people, SAME_PERSON } from '#lib/server/processors/people.ts';
import { resetProcessor, runProcessors } from '#lib/server/processors/run.ts';
import { openRoles } from '#lib/server/truth/relation.ts';
import { setRelation } from '#lib/server/truth/slots.ts';
import { logYou, YOU } from '#lib/server/you.ts';

/**
 * The pairs the user said are not one person, by thing id. A "No" is a choice, so it is a setting;
 * `samePeople` reads it.
 */
const NOT_SAME = 'people-not-same';

/** At most this many "Same person?" pairs at a time. */
const SAME_SHOWN = 3;

type Pair = [string, string];

/** One side of a "Same person?" pair: a person Uuli knows from messages, and the app they wrote in. */
interface SamePerson {
  id: string;
  name: string;
  /** The app most of their messages came from, or null when the log holds none. */
  where: string | null;
}

const isPair = (v: unknown): v is Pair =>
  Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string') && v[0] !== v[1];

/** A pair's key, the same whichever way round it was given. */
const pairKey = ([a, b]: Pair) => [a, b].sort().join('\n');

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

async function notSame(mem: Memory): Promise<Pair[]> {
  const saved = await mem.getSetting<unknown>(NOT_SAME);
  return Array.isArray(saved) ? saved.filter(isPair) : [];
}

/**
 * The app most of a person's messages came from: the one-to-one chats on their handles, and the
 * group messages a sender known only by name wrote, since that name is their handle.
 */
async function whereFrom(mem: Memory, handles: string[]): Promise<string | null> {
  const r = await mem.db.query<{ app: string }>(
    `select body->>'app' as app from events
     where kind = 'message' and body ? 'app'
       and (handles && $1::text[] or (body->>'group' = 'true' and body->>'sender' = any($1)))
     group by 1 order by count(*) desc, 1 limit 1`,
    [handles]
  );
  return r.rows[0]?.app ?? null;
}

/**
 * The ids a "No" may name a person by: their own, and each id their `keys` kept, such as the one
 * their name alone gave them before a rebuild scoped it to a group.
 */
const answersTo = (n: NodeRow) => new Set([n.id, ...strings(n.facts.keys)]);

/** Whether the user said `a` and `b` are not one person, by either one's id or a kept one. */
function saidNo(no: Pair[], a: NodeRow, b: NodeRow): boolean {
  const [ofA, ofB] = [answersTo(a), answersTo(b)];
  return no.some(([x, y]) => (ofA.has(x) && ofB.has(y)) || (ofA.has(y) && ofB.has(x)));
}

/**
 * People with the same name on two things, the user's "No" left out, at most three pairs. A
 * shared name alone never makes one person: only the user's yes does. A "No" on an id several
 * people kept hides each of their pairs: it only stops Uuli asking, so it errs on the safe side.
 */
async function samePeople(): Promise<{ a: SamePerson; b: SamePerson }[]> {
  const mem = await memory();
  const no = await notSame(mem);
  const persons = (await mem.nodes({ type: 'entity' }))
    .filter((n) => n.facts.kind === 'person')
    .sort((x, y) => (x.id < y.id ? -1 : 1));
  const byName = new Map<string, NodeRow[]>();
  for (const n of persons) {
    const name = n.label.trim().toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), n]);
  }
  const pairs: [NodeRow, NodeRow][] = [];
  for (const named of byName.values())
    named.forEach((a, i) =>
      named.slice(i + 1).forEach((b) => {
        if (!saidNo(no, a, b)) pairs.push([a, b]);
      })
    );
  const side = async (n: NodeRow): Promise<SamePerson> => ({
    id: n.id,
    name: n.label,
    where: await whereFrom(mem, strings(n.facts.handles))
  });
  return Promise.all(
    pairs.slice(0, SAME_SHOWN).map(async ([a, b]) => ({ a: await side(a), b: await side(b) }))
  );
}

/**
 * Your people from Photos, with what you told Uuli about each, and who may be one person. Photos
 * is read on the Mac only. Each person's `label` is how the connected AI's list names them (a
 * role, their name with names shared, else their contact number), saved before the answer so the
 * number shown is the one the AI reads.
 */
export async function GET() {
  // Before the Photos check: these people come from messages, not Photos.
  const same = await samePeople();
  // The switch governs every person an exit names, not only Photos people, so it reads as saved
  // with no Photos library too: Settings shows it there.
  const { shareNames } = await peopleSettings();
  const off = unavailable('people');
  if (off) return json({ access: 'no-library', people: [], shareNames, same, ...off });
  const access = await peopleAccess();
  if (access === 'off')
    return json(
      { access, people: [], shareNames, same, cached: hasPreviews() },
      { headers: { 'cache-control': 'no-store' } }
    );
  if (access !== 'ok') return json({ access, people: [], shareNames, same });
  const [people, namer, roles] = await Promise.all([
    readPeople(),
    openNamer(EXITS['mcp:my_list'].names),
    openRoles()
  ]);
  const labelled = people.map((p) => ({ ...p, label: namer.name(p.name) }));
  await namer.saved();
  // Who the page and what the user told Uuli disagree about: no role is named until they pick.
  const unsure = people.flatMap((p) => {
    const sides = roles.byName(p.name)?.sides;
    return sides ? [{ id: p.id, name: p.name, ...sides }] : [];
  });
  return json({ access, people: labelled, shareNames, same, unsure });
}

/**
 * The user's pick when their People page and what they told Uuli disagree about someone. "told"
 * takes the page's relationship away, so their telling stands; "page" tells Uuli the page's word,
 * as their newest telling. Either way the two agree after it.
 */
async function keepSide(id: unknown, keep: unknown) {
  if (typeof id !== 'string' || (keep !== 'told' && keep !== 'page'))
    return json({ error: 'keep needs a person and told or page' }, { status: 400 });
  const person = (await readPeople()).find((p) => p.id === id);
  if (!person) return json({ error: 'no such person' }, { status: 404 });
  const sides = (await openRoles()).byName(person.name)?.sides;
  if (!sides) return json({ ok: true });
  if (keep === 'page') await setRelation({ who: person.name, relation: sides.page, from: 'told' });
  else
    await changePeopleSettings((settings) => {
      delete settings.about[id]?.relationship;
    });
  return json({ ok: true });
}

/**
 * The user's answer to "Same person?". Yes is their own event in the log, so a replay merges the
 * two again; it answers the event's id for Undo, or 409 when Uuli's rules (a never-store rule, or
 * the secret check) keep it out. No is kept as a setting and hides the pair.
 */
async function answerSame(same: unknown, answer: unknown) {
  if (!isPair(same) || (answer !== 'yes' && answer !== 'no'))
    return json({ error: 'same needs two ids and a yes or no' }, { status: 400 });
  if (answer === 'no') {
    const mem = await memory();
    const saved = await notSame(mem);
    if (!saved.some((p) => pairKey(p) === pairKey(same)))
      await mem.setSetting(NOT_SAME, [...saved, same]);
    return json({ ok: true });
  }
  const { id } = await logYou(SAME_PERSON, { things: same });
  // Uuli's rules (a never-store rule, or the secret check) kept the yes out: nothing was merged,
  // and the pair stays on the page.
  if (!id) return json({ event: null }, { status: 409 });
  await runProcessors(PROCESSORS, { now: new Date() });
  return json({ event: id });
}

/**
 * Undo of a "Same person" yes: the yes leaves the log and the people are built again from what
 * is left, as Forget does, so the two are as they were before it.
 */
async function undoSame(undo: unknown) {
  const mem = await memory();
  const yes = (await mem.events({ sources: [YOU.id], kinds: [SAME_PERSON] })).find(
    (e) => e.id === undo
  );
  if (!yes) return json({ error: 'not a Same person answer' }, { status: 400 });
  await mem.deleteEvents([yes.id]);
  await resetProcessor(people.id);
  await runProcessors(PROCESSORS, { now: new Date() });
  return json({ ok: true });
}

/**
 * Say who someone is to you (written to their relation slot by `savePeopleSettings`), which word
 * stands when the page and what you told Uuli disagree, whether names may reach your AI, or
 * whether two people are one.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    photos?: unknown;
    deletePreviews?: unknown;
    id?: string;
    relationship?: string | null;
    note?: string;
    shareNames?: boolean;
    same?: unknown;
    answer?: unknown;
    undo?: unknown;
    keep?: unknown;
  };
  if ('deletePreviews' in body) {
    if (body.deletePreviews !== true || 'photos' in body)
      return json({ ok: false }, { status: 400 });
    const mem = await memory();
    if ((await mem.getSetting<{ photos?: boolean }>('access'))?.photos === true)
      return json({ ok: false }, { status: 409 });
    clearFacePreviews();
    await mem.setSetting('clear-face-previews', false);
    return json({ ok: true });
  }
  if ('photos' in body) {
    if (typeof body.photos !== 'boolean') return json({ ok: false }, { status: 400 });
    await (await memory()).mergeSetting('access', { photos: body.photos });
    return json({ ok: true });
  }
  if ('undo' in body) return undoSame(body.undo);
  if ('keep' in body) return keepSide(body.id, body.keep);
  if ('same' in body) return answerSame(body.same, body.answer);
  await changePeopleSettings((settings) => {
    if (typeof body.shareNames === 'boolean') settings.shareNames = body.shareNames;
    if (!body.id) return;
    const now = settings.about[body.id] ?? {};
    if (body.relationship === null) delete now.relationship;
    // Several people may be "me": Photos often keeps one person as more than one face group.
    else if (body.relationship && (RELATIONSHIPS as readonly string[]).includes(body.relationship))
      now.relationship = body.relationship as (typeof RELATIONSHIPS)[number];
    if (typeof body.note === 'string') now.note = body.note.slice(0, 200);
    settings.about[body.id] = now;
  });
  return json({ ok: true });
}
