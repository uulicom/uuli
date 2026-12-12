// The people the user's messages name. It is a contract processor, so it builds only on the
// contract's shapes and changes memory only through its writer, as a plugin would.
import { createHash } from 'node:crypto';
import type { MemoryWriter, Processor, Thing, UuliEvent } from '@uuli/contract';
import { identityKey } from '@uuli/funnel';

/** A Contacts card that holds two or more of one person's handles. Its handles are the keys. */
export const CARD = 'card';

/** The user's yes that two people are one. Its body is `{ things: [a, b] }`, two thing ids. */
export const SAME_PERSON = 'same-person';

/** A person's id, from their handle (so two people with one name stay two), hashed to hide it. */
export function personId(handle: string): string {
  const hash = createHash('sha1').update(handle.trim().toLowerCase()).digest('hex');
  return `e:p-${hash.slice(0, 12)}`;
}

/**
 * The handle that names the sender; a group's own handle never does. With none, the sender's name
 * scoped to the group stands in, so two Sams in two groups stay two.
 */
function senderHandle(e: UuliEvent, sender: string): { handle: string; scoped: boolean } {
  const conversation = e.body.conversation;
  const group = e.body.group === true && typeof conversation === 'string' ? conversation : null;
  const own = e.handles.find((h) => h !== group);
  if (own) return { handle: own, scoped: false };
  return group ? { handle: `${group}/${sender}`, scoped: true } : { handle: sender, scoped: false };
}

type NamedBy = NonNullable<Thing['named']>['by'];

/** Where a sender name comes from: Messages names come only from Contacts. */
const namedBy = (e: UuliEvent): NamedBy => (e.body.app === 'Messages' ? 'contacts' : 'message');

/** `thing` named by a one-to-one message: the last read wins, but never over a Contacts name. */
function renamed(thing: Thing, name: string, by: NamedBy): Thing {
  if (by === 'message' && thing.named?.by === 'contacts') return thing;
  return { ...thing, name, named: { by } };
}

/** The key a one-to-one chat links its person by (their number or address); a group has none. */
export function chatKey(e: UuliEvent): string | null {
  const conversation = e.body.conversation;
  if (e.body.group === true || typeof conversation !== 'string') return null;
  return identityKey(conversation);
}

/** Each string once, in the order first seen, so a replay builds the same lists. */
const union = (...lists: string[][]): string[] => [...new Set(lists.flat())];

/** `thing` with `add` joined to its handles, keys and aliases, and `lastSeen` moved on to `at`. */
function grown(
  thing: Thing,
  add: { handles: string[]; keys: string[]; aliases: string[] },
  at: string
): Thing {
  const keys = union(thing.keys ?? [], add.keys);
  return {
    ...thing,
    aliases: union(thing.aliases, add.aliases),
    handles: union(thing.handles, add.handles),
    ...(keys.length ? { keys } : {}),
    // The log is read in order, so a later event moves `lastSeen` on and never back.
    lastSeen: at > thing.lastSeen ? at : thing.lastSeen
  };
}

const same = (a: Thing, b: Thing) => JSON.stringify(a) === JSON.stringify(b);

async function onMessage(e: UuliEvent, memory: MemoryWriter): Promise<void> {
  const sender = e.body.sender;
  if (e.body.fromMe === true || typeof sender !== 'string' || !sender.trim()) return;
  const { handle, scoped } = senderHandle(e, sender);
  const key = chatKey(e) ?? (!scoped && e.body.group === true ? identityKey(handle) : null);
  // A name scoped to a group keeps the id that name alone gave before, for "Same person" yeses
  // that name it. It is never looked up here, so it never ties two groups' Sams together.
  const keys = [...(key ? [key] : []), ...(scoped ? [personId(sender)] : [])];
  const by = namedBy(e);
  // By the raw handle first, then by the key: WhatsApp and Messages on one phone are one person.
  const known =
    (await memory.thingByHandle(handle)) ?? (key ? await memory.thingByHandle(key) : null);
  if (known) {
    // The sender's name here joins the aliases, as it would had the two been merged later.
    const next = grown(known, { handles: [handle], keys, aliases: [sender] }, e.at);
    // A group shows whatever name they set there, so it never renames them.
    const named = e.body.group === true ? next : renamed(next, sender, by);
    if (!same(named, known)) await memory.thing(named);
    return;
  }
  await memory.thing({
    id: personId(key ?? handle),
    kind: 'person',
    name: sender,
    aliases: [sender],
    handles: [handle],
    ...(keys.length ? { keys } : {}),
    named: { by },
    firstSeen: e.at,
    lastSeen: e.at
  });
}

/**
 * Merges the people named into the one seen first (ties: lower id), with every handle, key and
 * alias, plus `keys`. A Contacts name wins. `who` elsewhere is never rewritten: names stay aliases.
 */
async function merge(named: (Thing | null)[], keys: string[], memory: MemoryWriter): Promise<void> {
  const byId = new Map<string, Thing>();
  for (const t of named) if (t?.kind === 'person') byId.set(t.id, t);
  const things = [...byId.values()].sort(
    (a, b) => a.firstSeen.localeCompare(b.firstSeen) || (a.id < b.id ? -1 : 1)
  );
  const [keeper, ...rest] = things;
  if (!keeper) return;
  const lastSeen = things.reduce((at, t) => (t.lastSeen > at ? t.lastSeen : at), keeper.lastSeen);
  const naming = things.find((t) => t.named?.by === 'contacts') ?? keeper;
  const grownKeeper = grown(
    keeper,
    {
      handles: union(...rest.map((t) => t.handles)),
      keys: union(...rest.map((t) => t.keys ?? []), keys),
      aliases: union(...rest.map((t) => t.aliases))
    },
    lastSeen
  );
  const next =
    naming === keeper ? grownKeeper : { ...grownKeeper, name: naming.name, named: naming.named };
  if (!same(next, keeper)) await memory.thing(next);
  for (const t of rest) await memory.dropThing(t.id);
}

/** The thing ids a `same-person` event names. */
function namedIds(e: UuliEvent): string[] {
  const things = e.body.things;
  return Array.isArray(things) ? things.filter((t) => typeof t === 'string') : [];
}

/**
 * The thing a "Same person" yes names by `id`, else the one person who kept it as a key. When
 * several did, it names no one.
 */
async function sameThing(id: string, memory: MemoryWriter): Promise<Thing | null> {
  const thing = await memory.thingById(id);
  if (thing) return thing;
  const had = await memory.thingsByKey(id);
  if (had.length > 1)
    console.warn(`uuli: a Same person yes names ${had.length} people by one name; they stay apart`);
  return had.length === 1 ? had[0] : null;
}

async function apply(e: UuliEvent, memory: MemoryWriter): Promise<void> {
  if (e.kind === CARD) {
    const found = await Promise.all(e.handles.map((key) => memory.thingByHandle(key)));
    await merge(found, e.handles, memory);
  } else if (e.kind === SAME_PERSON) {
    await merge(await Promise.all(namedIds(e).map((id) => sameThing(id, memory))), [], memory);
  } else await onMessage(e, memory);
}

export const people: Processor = {
  id: 'uuli.people',
  version: 4,
  listens: ['message', CARD, SAME_PERSON],
  apply
};
