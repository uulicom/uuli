// The people the user talks with one to one, measured, for the reveal's people view: each person
// once across their chat apps (a Messages chat and a WhatsApp chat with one number are one person),
// and a person with no name kept under their handle, so the gate numbers them ("contact 3")
// rather than leaving them out. Read on the Mac from kept passages.
// Why: docs/decisions/2026-12-08_messages-read-newest-first-and-say-what-they-missed.md.
import type { AccessChoice } from '@uuli/contract';
import { handleKey, identityKey, loadContacts } from '@uuli/funnel';
import type { Db, PassageRow } from '@uuli/memory';
import { readHome } from '../homes.ts';
import { personOfMessage } from '../truth/formed.ts';

/** One person the user talks with one to one, over the last 90 days. */
export interface ClosePerson {
  /** The name a chat gives them, or with none, their handle (`named` false). */
  who: string;
  named: boolean;
  nameSource: 'contacts' | 'chat' | 'conflicting-cards' | 'unnamed';
  /** Their one-to-one conversations, busiest first, and the apps those are in. */
  conversations: string[];
  apps: string[];
  /** Exact app and conversation pairs for matching individual sent examples locally. */
  directGroups?: string[];
  /** Person ids, for a truth's cite. */
  persons: string[];
  n: number;
  mine: number;
  days: number;
  weeks: number;
  night: number;
  firsts: number;
  lasts: number;
  /** The user's median reply in minutes, or null. */
  reply: number | null;
  /** Their share of every message the user sent anyone one to one, in percent. */
  share: number;
}

/** The heading already identifies the other person. Never repeat a stale chat title as their name. */
export function directExample<T extends PassageRow>(row: T, person: ClosePerson): T {
  return { ...row, title: row.app, who: row.from_me || !person.named ? null : person.who };
}

/** A conversation's handle as a person reads it: a phone server or the like taken off. */
const bare = (conversation: string) => conversation.replace(/@[a-z.]*whatsapp\.net$|@c\.us$/i, '');

/** One-to-one conversations of the last 90 days: one other voice at most, never a group's title. */
interface Chat {
  conversation: string;
  app: string;
  who: string | null;
  contactNames?: Set<string>;
  n: number;
}

/**
 * Groups conversations by person: two meet when they share a phone or address (`identityKey`) or
 * the people processor holds both handles on one person. Returns each group, busiest first.
 */
async function byPerson(db: Db, chats: Chat[]): Promise<Chat[][]> {
  const parent = chats.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (a: number, b: number) => void (parent[find(a)] = find(b));
  const firstWith = new Map<string, number>();
  const meet = (key: string, i: number) => {
    const at = firstWith.get(key);
    if (at === undefined) firstWith.set(key, i);
    else join(i, at);
  };
  const keys = chats.map((c) => identityKey(c.conversation));
  keys.forEach((key, i) => {
    if (key) meet(key, i);
  });
  const nodes = await db.query<{ id: string; handles: string[]; contact_name: string | null }>(
    `select id, array(select jsonb_array_elements_text(facts->'handles') union all select jsonb_array_elements_text(facts->'keys')) as handles,
       case when not hidden and facts->>'kind' = 'person' and facts->'named'->>'by' = 'contacts'
         then label end as contact_name from nodes
     where type = 'entity' and (facts->'handles' ?| $1::text[] or facts->'keys' ?| $2::text[])`,
    [chats.map((c) => c.conversation), keys.filter((k) => k !== null)]
  );
  for (const node of nodes.rows) {
    const handles = new Set(node.handles);
    chats.forEach((c, i) => {
      const key = keys[i];
      if (!handles.has(c.conversation) && !(key && handles.has(key))) return;
      meet(`node:${node.id}`, i);
      if (node.contact_name && !identityKey(node.contact_name))
        (c.contactNames ??= new Set()).add(node.contact_name);
    });
  }
  const groups = new Map<number, Chat[]>();
  chats.forEach((c, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), c]));
  return [...groups.values()].map((g) => g.sort((a, b) => b.n - a.n));
}

/**
 * The `limit` people the user talks with most one to one over the last 90 days, measured on
 * their own clock (`tz`), each person once across apps, named or not.
 */
export async function closePeople(db: Db, tz: string, limit: number): Promise<ClosePerson[]> {
  const chats = (
    await db.query<Chat>(
      `select conversation, app, (array_agg(who order by at desc, id) filter (where who is not null and not coalesce(from_me, false)))[1] as who,
              count(*)::int as n
       from passages
       where source = 'messages' and kind = 'message' and conversation is not null
         and at >= now() - interval '90 days'
       group by conversation, app
       having bool_and(title like app || ', with %')`
    )
  ).rows;
  if (!chats.length) return [];
  const groups = await byPerson(db, chats);
  const home = readHome();
  const access = (
    await db.query<{ value: AccessChoice }>("select value from settings where key = 'access'")
  ).rows[0]?.value;
  const current = home && access?.deep?.messages ? await loadContacts(home) : undefined;
  // Each group's key: the handle that sorts first, so a person keeps one key from run to run.
  const keyOf = (g: Chat[]) => g.map((c) => c.conversation).sort()[0];
  const map = groups.flatMap((g) => g.map((c) => [c.conversation, keyOf(g)] as const));
  const stats = await db.query<{
    person: string;
    n: number;
    mine: number;
    days: number;
    weeks: number;
    night: number;
    firsts: number;
    lasts: number;
    reply: number | null;
    share: number;
  }>(
    `with map as (select * from unnest($2::text[], $3::text[]) as x(conversation, person)),
     m as (
       select map.person, (p.at at time zone $1) as t, coalesce(p.from_me, false) as mine,
              lag(coalesce(p.from_me, false)) over (partition by p.conversation order by p.at) as prev_mine,
              lag(p.at) over (partition by p.conversation order by p.at) as prev_at, p.at
       from passages p join map using (conversation)
       where p.source = 'messages' and p.kind = 'message' and p.at >= now() - interval '90 days'),
     sent as (
       select person, t,
              row_number() over (partition by t::date order by t) as first_n,
              row_number() over (partition by t::date order by t desc) as last_n
       from m where mine),
     total as (select count(*)::float as n from sent)
     select m.person, count(*)::int as n,
            count(*) filter (where m.mine)::int as mine,
            count(distinct m.t::date)::int as days,
            count(distinct date_trunc('week', m.t))::int as weeks,
            count(*) filter (where extract(hour from m.t) < 5 or extract(hour from m.t) >= 22)::int as night,
            (select count(*) from sent where sent.person = m.person and first_n = 1)::int as firsts,
            (select count(*) from sent where sent.person = m.person and last_n = 1)::int as lasts,
            percentile_cont(0.5) within group (order by extract(epoch from (m.at - m.prev_at)) / 60)
              filter (where m.mine and m.prev_mine = false) as reply,
            round(100 * count(*) filter (where m.mine) / greatest((select n from total), 1))::int as share
     from m group by m.person order by weeks desc, days desc, n desc, m.person limit $4`,
    [tz, map.map(([c]) => c), map.map(([, p]) => p), limit]
  );
  const byKey = new Map(groups.map((g) => [keyOf(g), g]));
  const out: ClosePerson[] = [];
  for (const s of stats.rows) {
    const group = byKey.get(s.person) ?? [];
    const linked = group.flatMap((c) => {
      const card = identityKey(c.conversation) && current?.get(handleKey(c.conversation));
      return card ? [card.name] : [];
    });
    const cards = new Set(
      linked.length ? linked : group.flatMap((c) => [...(c.contactNames ?? [])])
    );
    // A linked Contacts name outranks a chat nickname. Conflicting cards leave the person unnamed.
    let name = group.find((c) => c.who)?.who;
    if (cards.size) name = cards.size === 1 ? [...cards][0] : undefined;
    const persons: string[] = [];
    for (const c of group) {
      const theirs = await db.query<{ item: string }>(
        `select item from passages where source = 'messages' and kind = 'message' and conversation = $1
         and not coalesce(from_me, false) and item like 'messages:%' limit 1`,
        [c.conversation]
      );
      const id = theirs.rows[0]
        ? await personOfMessage(db, theirs.rows[0].item.slice('messages:'.length))
        : null;
      if (id && !persons.includes(id)) persons.push(id);
    }
    out.push({
      who: name ?? bare(s.person),
      named: !!name,
      nameSource:
        cards.size > 1 ? 'conflicting-cards' : cards.size ? 'contacts' : name ? 'chat' : 'unnamed',
      conversations: group.map((c) => c.conversation),
      apps: [...new Set(group.map((c) => c.app))],
      directGroups: group.map((c) => c.app + ':' + c.conversation),
      persons,
      n: s.n,
      mine: s.mine,
      days: s.days,
      weeks: s.weeks,
      night: s.night,
      firsts: s.firsts,
      lasts: s.lasts,
      reply: s.reply,
      share: s.share
    });
  }
  return out;
}
