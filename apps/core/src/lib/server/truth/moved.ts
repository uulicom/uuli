// A message that moves or calls off an event in the user's calendar, as a claim on that event
// (docs/decisions/2026-12-08_facts-hold-between-answers.md). The on-Mac ask reader says whether a
// line moves or calls off a plan, in any language; with no reader on this Mac, nothing is read.
// The event is found only by id: the list item whose evidence holds the message and is linked to
// an event (`keepers.event_ref`). The new time is that item's due as the sorter or the user set it;
// no date is read from the words, no zone guessed and no event matched by its title. From the user,
// or from a person they know about an entry they made themselves (`messaged` in `settle.ts`), it
// settles the event's start, and the calendar's time rides beside it as "the calendar still says".
// Fatou, a blind run, 7 Dec: Hélène's "le client avance la livraison à mercredi midi" lost to the
// calendar's Friday entry, and Uuli later told her the calendar had not been wrong.
import { dayOf, type Day, type Due, type SlotValues } from '@uuli/contract';
import type { Db } from '@uuli/memory';
import { memory } from '@uuli/memory';
import { readAsks, type AskRead } from '@uuli/models';
import { apply } from './apply.ts';
import { personOfMessage } from './formed.ts';
import { eventRefOf } from './linked-event.ts';
import { events, type EventNow } from './now.ts';
import { sameValue } from './settle.ts';
import { sayDue } from './say.ts';

/** The least a message needs to move an event: what it says, when, and from whom. */
export interface MovedMsg {
  id: string;
  at: string;
  fromMe: boolean;
  text: string;
}

/**
 * What a message says of a plan, as the ask reader read it: moved, off, or nothing. With no read
 * (no reader on this Mac), nothing. A line that both moves and cancels is a move.
 */
export function changeOf(read: AskRead | null): 'moved' | 'off' | null {
  if (!read) return null;
  return read.kinds.includes('moved') ? 'moved' : read.kinds.includes('called_off') ? 'off' : null;
}

/** How far back a message may move an event: older ones were read when they came. */
export const MOVED_REACH_DAYS = 14;
/** How far ahead an event may be moved from. */
const AHEAD_DAYS = 60;
const DAY_MS = 86_400_000;

/** The event's start as a slot value, moved to `due` with its length kept. */
function startValue(e: EventNow, due: Due): SlotValues['event.start'] {
  if ('day' in due) return { day: due.day };
  const length = e.end ? Date.parse(e.end) - Date.parse(e.at) : 0;
  return length > 0
    ? { at: due.at, end: new Date(Date.parse(due.at) + length).toISOString() }
    : { at: due.at };
}

/**
 * The event a message is about by id, and the due of the list item that names it: the next open
 * occurrence of the event linked to a list item whose evidence holds the message
 * (`keepers.event_ref`). Null when no such item is linked, or its event has no occurrence ahead;
 * two linked items naming two events are no answer either.
 */
async function linkedEvent(
  db: Db,
  msg: string,
  open: EventNow[]
): Promise<{ e: EventNow; due: Due | null } | null> {
  const r = await db.query<{
    event_ref: string;
    due: Date | string | null;
    due_day: string | null;
  }>(
    `select distinct event_ref, due, due_day::text as due_day from keepers
      where evidence ? $1 and event_ref is not null`,
    [msg]
  );
  if (new Set(r.rows.map((x) => x.event_ref)).size !== 1) return null;
  const ref = r.rows[0].event_ref;
  const e = open
    .filter((x) => eventRefOf(x.ref.slice('event:'.length)) === ref)
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (!e) return null;
  // Two items naming the one event with two dues say no one time.
  const dues = r.rows.map((x): Due | null =>
    x.due
      ? { at: new Date(x.due).toISOString() }
      : x.due_day
        ? { day: x.due_day.slice(0, 10) as Day }
        : null
  );
  const one = dues.every((d) => JSON.stringify(d) === JSON.stringify(dues[0])) ? dues[0] : null;
  return { e, due: one };
}

/**
 * Reads each message for a move or a call-off of an event ahead, with the ask reader, and keeps it
 * as a claim on the event its list item is linked to, by id, once per message. Returns how many
 * claims it wrote. Never throws for one message.
 */
export async function noticeMovedEvents(
  db: Db,
  msgs: readonly MovedMsg[],
  now = new Date()
): Promise<number> {
  const inReach = msgs.filter((m) => Date.parse(m.at) >= now.getTime() - MOVED_REACH_DAYS * DAY_MS);
  if (!inReach.length) return 0;
  const mem = await memory();
  const done = new Set(
    (await mem.claims({ slots: ['event.start', 'event.on'] })).flatMap((c) => c.evidence)
  );
  // Each line not kept yet, read on this Mac; the vectors are the ones memory keeps.
  const unread = inReach.filter((m) => !done.has(`messages:${m.id}`));
  const reads = await readAsks(unread.map((m) => m.text.trim()));
  const change = new Map<string, 'moved' | 'off'>();
  for (const [i, m] of unread.entries()) {
    const c = changeOf(reads[i]);
    if (c) change.set(m.id, c);
  }
  const recent = unread.filter((m) => change.has(m.id));
  if (!recent.length) return 0;
  const ahead = (
    await events(new Date(now.getTime() - DAY_MS), new Date(now.getTime() + AHEAD_DAYS * DAY_MS), {
      now
    })
  ).filter((e) => !!e.title && !e.invited);
  let n = 0;
  for (const m of recent) {
    const evidence = `messages:${m.id}` as const;
    if (done.has(evidence)) continue;
    try {
      const sent = new Date(m.at);
      const off = change.get(m.id) === 'off';
      // Only an event that had not started when the message came, and only by id.
      const open = ahead.filter((e) => Date.parse(e.at) > sent.getTime());
      const linked = await linkedEvent(db, m.id, open);
      if (!linked) continue;
      const person = m.fromMe ? null : await personOfMessage(db, m.id);
      const source = m.fromMe ? ('you' as const) : person ? (`person:${person}` as const) : null;
      if (!source) continue;
      const who = m.fromMe ? 'You' : 'A message';
      if (off) {
        await apply('message', [
          {
            op: 'add',
            claim: {
              subject: linked.e.ref,
              slot: 'event.on',
              value: { on: false },
              about: person ? [person] : [],
              text: `${who} on ${sayDue({ day: dayOf(sent) }, now)} said it is off.`,
              words: m.text.slice(0, 600),
              wordsBy: m.fromMe ? 'you' : 'them',
              source,
              origin: 'messages',
              force: 'settles',
              bound: 'exact',
              saidAt: m.at,
              evidence: [evidence]
            }
          }
        ]);
        n++;
        continue;
      }
      // The new time is the linked item's due, as the sorter or the user set it. None: nothing
      // is guessed.
      const due = linked.due;
      const dueAt = due && ('at' in due ? Date.parse(due.at) : Date.parse(due.day));
      // A time before the message was sent is no move.
      if (!due || !dueAt || dueAt < sent.getTime() - DAY_MS) continue;
      const value = startValue(linked.e, due);
      const was: SlotValues['event.start'] =
        linked.e.allDay && linked.e.day
          ? { day: linked.e.day }
          : { at: linked.e.at, ...(linked.e.end ? { end: linked.e.end } : {}) };
      // Already there: nothing moved.
      const sameDay = 'day' in value && 'at' in was && dayOf(new Date(was.at)) === value.day;
      if (sameValue(value, was) || sameDay) continue;
      await apply('message', [
        {
          op: 'add',
          claim: {
            subject: linked.e.ref,
            slot: 'event.start',
            value,
            about: person ? [person] : [],
            text: `${who} on ${sayDue({ day: dayOf(sent) }, now)} moved it to ${sayDue(due, now)}.`,
            words: m.text.slice(0, 600),
            wordsBy: m.fromMe ? 'you' : 'them',
            source,
            origin: 'messages',
            force: 'settles',
            bound: 'exact',
            saidAt: m.at,
            evidence: [evidence]
          }
        }
      ]);
      n++;
    } catch (e) {
      console.error('uuli: a message that moves an event could not be kept', e);
    }
  }
  return n;
}

/**
 * The messages of the last `MOVED_REACH_DAYS` days, as memory keeps their words (`passages`), read
 * again for moves. The calendar ahead calls it after each read: a read that came after the messages
 * (they are often read first) is the first chance to bind them. Marcus, eval 13: the list read his
 * conference message 0.1 s before the calendar loaded, saw no events, and never read it again.
 * Each message still makes at most one claim (`noticeMovedEvents` skips one already kept).
 */
export async function noticeMovedInKept(db: Db, now = new Date()): Promise<number> {
  const r = await db.query<{
    id: string;
    at: Date | string;
    from_me: boolean | null;
    text: string;
  }>(
    `select id, at, from_me, text from passages
      where source in ('messages', 'mail') and kind in ('message', 'alert')
        and at >= $1 and at <= $2
      order by at`,
    [new Date(now.getTime() - MOVED_REACH_DAYS * DAY_MS).toISOString(), now.toISOString()]
  );
  const msgs: MovedMsg[] = r.rows
    .filter((p) => p.id.startsWith('msg:'))
    .map((p) => ({
      id: p.id.slice('msg:'.length),
      at: new Date(p.at).toISOString(),
      fromMe: p.from_me === true,
      text: p.text
    }));
  return msgs.length ? noticeMovedEvents(db, msgs, now) : 0;
}
