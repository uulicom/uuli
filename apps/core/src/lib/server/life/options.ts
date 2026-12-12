// What a person can put in a bucket by hand: the people they described on the People
// page and the people they message, their chats, their code, their named topics and things, and
// their calendars. Only what Memory would show: names, never keyword lists or everyday words.
import { memory } from '@uuli/memory';
import { peopleSettings, readPeople, type Person } from '../people.ts';
import { presentable } from '../presentable.ts';
import { thingName } from '../processors/plain-words.ts';
import { listRows } from '../truth/list.ts';
import type { Member } from './candidates.ts';

export interface Options {
  people: Member[];
  chats: Member[];
  projects: Member[];
  topics: Member[];
  things: Member[];
  calendars: Member[];
}

const SYSTEM_CALENDAR =
  /^(birthdays|.*holidays|found in .*|scheduled reminders|siri suggestions|default|reminders|subscribed calendars|other)$/i;
const GENERIC_CHAT = /^(group chat|messages message|whatsapp message)\b/i;

/** Each group's best 20 for `q` (any part of the name, any case), heaviest first, each name once. */
export async function bucketOptions(q = ''): Promise<Options> {
  const mem = await memory();
  const needle = q.trim().toLowerCase();
  const pick = (list: Member[]) => {
    const seen = new Set<string>();
    return list
      .filter((m) => !needle || m.label.toLowerCase().includes(needle))
      .sort((a, b) => b.weight - a.weight)
      .filter((m) => {
        const k = m.label.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 20);
  };
  const items = await mem.nodes({ type: 'item' });
  const about = (await peopleSettings().catch(() => ({ about: {} }))).about as Record<
    string,
    { relationship?: string }
  >;
  const photos = await readPeople().catch(() => [] as Person[]);
  const people: Member[] = [
    ...photos
      .filter((p) => about[p.id]?.relationship !== 'me')
      .map((p) => ({
        kind: 'person' as const,
        label: p.name,
        weight: p.photos + 1000,
        ...(about[p.id]?.relationship ? { detail: about[p.id].relationship } : {})
      })),
    ...items
      .filter((i) => i.source === 'messages' && i.kind === 'conversation')
      .filter((i) => !GENERIC_CHAT.test(i.label) && !/\b(group|chat)\b/i.test(i.label))
      .map((i) => ({ kind: 'person' as const, label: i.label, weight: i.weight }))
  ];
  // Who the list's items are with, as the truth layer holds the list, most items first.
  const byWho = new Map<string, number>();
  for (const k of await listRows({ status: 'all' }))
    if (k.who) byWho.set(k.who, (byWho.get(k.who) ?? 0) + 1);
  const chats: Member[] = [...byWho]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 200)
    .filter(([who]) => !GENERIC_CHAT.test(who))
    .map(([who, n]) => ({ kind: 'chat' as const, label: who, weight: n }));
  const projects: Member[] = items
    .filter((i) => i.source === 'git' && i.kind === 'repo')
    .map((i) => ({
      kind: 'project' as const,
      label: i.label,
      weight: Number(i.facts.commits90d ?? 0) + 1
    }));
  const topics: Member[] = (await mem.nodes({ type: 'topic' }))
    .filter((t) => presentable(t))
    .map((t) => ({
      kind: 'topic' as const,
      label: t.label,
      weight: Number(t.facts.size ?? t.weight),
      id: t.id
    }));
  const things: Member[] = (await mem.nodes({ type: 'entity' }))
    .filter((t) => !t.facts.by && presentable(t))
    .map((t) => ({
      kind: 'thing' as const,
      label: thingName(t.label, Array.isArray(t.facts.aliases) ? t.facts.aliases : []),
      weight: Number(t.facts.items ?? 1),
      id: t.id
    }));
  const calendars: Member[] = items
    .filter(
      (i) => i.source === 'calendar' && i.kind === 'calendar' && !SYSTEM_CALENDAR.test(i.label)
    )
    .map((i) => ({
      kind: 'calendar' as const,
      label: i.label,
      weight: i.weight,
      ...(typeof i.facts.account === 'string' ? { detail: i.facts.account } : {})
    }));
  return {
    people: pick(people),
    chats: pick(chats),
    projects: pick(projects),
    topics: pick(topics),
    things: pick(things),
    calendars: pick(calendars)
  };
}
