import { record, span } from '../diagnostics.ts';
import { backgroundPaused } from '../ai/plan-usage.ts';
// The list processor: new messages become keepers while the watcher collects, read by the user's AI
// with sorting on and by the reader on this Mac with it off. Every call refreshes against the
// calendar, so past plans retire. A message older than the cut-off (a day before Uuli first read
// Messages) makes nothing: a live list, not an inbox of old chores.
import { listUpdated } from '../watch/list-events.ts';
import { revealPlaying } from '../after-run.ts';
import { type AccessChoice, type AgentChoice, DAY_MS, type UuliEvent } from '@uuli/contract';
import type { Msg } from '@uuli/funnel';
import { readAsks } from '@uuli/models';
import { backgroundWork, breathe, memory, type Db, type LoggedEvent } from '@uuli/memory';
import { openGate } from '../gate/index.ts';
import { ownerNames } from '../owner.ts';
import { LINK, scamCheck } from '../scams.ts';
import { personOfMessage } from '../truth/formed.ts';
import { roleOf } from '../truth/relation.ts';
import {
  aimedOnly,
  aimOf,
  candidates,
  lineAs,
  type Aim,
  type Candidate
} from '../watch/extract.ts';
import { listRow } from '../truth/list.ts';
import { noticeMovedEvents } from '../truth/moved.ts';
import { keep, kindOf, noticeChanges, refresh } from '../watch/keepers.ts';
import { mailAsLine } from '../watch/mail-line.ts';
import { mutedKeys, placeKey } from '../watch/muted.ts';
import { sortWithAgent, type SorterResult, type SortInput } from '../watch/sort.ts';
import { apply, attach, openItemsFor, type Found, type ListLine } from '../watch/path.ts';
import { calendarForList, linkEvent } from '../truth/linked-event.ts';
import { readBeforeUpdate } from '../sources/floors.ts';
import { messageOf } from '../sources/messages.ts';
import { firstReadAt } from '../sources/read.ts';
import { collectingState } from './moments.ts';
import { inLogTurn, type CoreProcessor } from './run.ts';

/** The most lines one finding call reads. */
const BATCH = 40;

/**
 * How many times a line is sent to the sorter before the reader on this Mac reads it instead: the
 * first call and two more, on later sweeps, each in batches half the size of the last
 * (docs/decisions/2026-12-08_a-failed-sort-is-tried-again.md).
 */
export const SORT_TRIES = 3;

/** The setting that holds the lines a failed sort call left for the next sweep, by log event id. */
const RETRY_SETTING = 'sort-retry';

/** Lines waiting for the sorter again: their log events' ids and how many calls failed on them. */
type RetryBatch = { ids: string[]; tries: number };

/** A watcher's line's log event: a mail's id is its event's, a message's has the source's prefix. */
const eventIdOf = (m: Msg): string => (m.id.startsWith('mail:') ? m.id : `messages:${m.id}`);

/**
 * Steps 1 and 2 of the one path in (`watch/path.ts`) with sorting on: the user's AI reads every
 * new line in batches of `BATCH`, with the open items they may be about, and says for each which
 * item it is about, what it does, what kind of new thing it is and who it is for (`for`). A line
 * about an item already listed joins that item (`apply`); a new thing goes to `keep`. Lines go
 * oldest first, so a later line the AI says is about the job an earlier line in its call brought
 * (`same_as`) joins the item that line made, never a second one. An ask or a problem report for
 * someone else is no item. A line the link check flags is a scam whatever the AI says. Returns
 * the ids of the lines the AI read; a failed call's lines wait for the next sweep (`retrySorts`),
 * counted as read, until their last try (`SORT_TRIES`), when the reader on this Mac reads them.
 */
export async function sortLines(
  lines: Msg[],
  opts: {
    agent: AgentChoice;
    context: Msg[];
    now: Date;
    /** How many sort calls already failed on these lines (`SORT_TRIES`). */
    tries?: number;
  }
): Promise<Set<string>> {
  const read = new Set<string>();
  const tries = opts.tries ?? 0;
  if (!lines.length) return read;
  const mem = await memory();
  const later: string[] = [];
  const deferred: string[] = [];
  const waits = new Set<string>();
  const sorted = new Map<Msg, SorterResult>();
  const byConv = new Map<string, Msg[]>();
  for (const m of opts.context)
    byConv.set(placeKey(m.app, m.conversation), [
      ...(byConv.get(placeKey(m.app, m.conversation)) ?? []),
      m
    ]);
  const before = (m: Msg) =>
    (byConv.get(placeKey(m.app, m.conversation)) ?? []).filter((b) => b.at < m.at).slice(-2);
  // Oldest first, so a later line can say it is about the job an earlier one brings (`same_as`).
  const inputs: SortInput[] = [];
  for (const msg of [...lines].sort((a, b) => timeOf(a) - timeOf(b)))
    inputs.push({
      msg,
      before: before(msg),
      ...(msg.group && !msg.fromMe ? { replyToMine: await replyToMine(mem.db, msg) } : {})
    });
  // Each try reads half as many lines a call as the one before.
  const size = Math.max(5, BATCH >> tries);
  for (let i = 0; i < inputs.length; i += size) {
    if (backgroundPaused(opts.agent)) {
      // Unsent lines keep their original retry budget and are rechecked on the next sweep.
      for (const { msg } of inputs.slice(i)) {
        deferred.push(eventIdOf(msg));
        read.add(msg.id);
        waits.add(msg.id);
      }
      break;
    }
    const batch = inputs.slice(i, i + size);
    const r = await span(async () => {
      if (tries)
        record('sort.retry', { provider: opts.agent.cli, attempt: tries + 1, items: batch.length });
      return sortWithAgent(opts.agent, batch, {
        gate: await openGate('sort'),
        now: opts.now,
        items: await openItemsFor(
          batch.map((x) => x.msg),
          opts.now
        )
      });
    });
    if (!r) {
      // A call that failed or ran out of time is tried again on a later sweep, in smaller
      // batches; nothing reads it now, so it is never kept twice. After the last try the reader
      // on this Mac reads it (not counted as read here).
      if (tries + 1 < SORT_TRIES)
        for (const x of batch) {
          read.add(x.msg.id);
          waits.add(x.msg.id);
          later.push(eventIdOf(x.msg));
        }
      continue;
    }
    for (const [k, v] of r) sorted.set(k, v);
    for (const x of batch) read.add(x.msg.id);
  }
  if (later.length) await waitForSort(later, tries + 1);
  if (deferred.length) await waitForSort(deferred, tries);
  // The item each line made or joined: a later line the AI says is about the same job
  // (`same_as`) joins that item, never a second one.
  const made = new Map<Msg, string>();
  const targetOf = (s: SorterResult): string | null =>
    s.item ?? (s.sameAs ? made.get(s.sameAs as Msg) : undefined) ?? null;

  async function keepOne(m: Msg): Promise<string | null> {
    // The link check's word stands whatever the AI says, so Defender lists what chat calls one.
    const flagged = scamCheck(m) ? candidates(m) : [];
    if (flagged.length) return keep(mem.db, flagged[0], sorted.get(m), opts.now);
    const s = sorted.get(m);
    if (!s || s.refused) return null;
    const target = targetOf(s);
    if (target && s.keep) {
      // The user's own answer to an ask in that ask's conversation is their reply to it: `keep`
      // takes the ask on. Anything else about a listed item joins it.
      const own = await listRow(target, { now: opts.now });
      const reply =
        m.fromMe &&
        (own?.kind === 'ask' || own?.kind === 'support') &&
        own.conversation === m.conversation;
      if (!reply) {
        // A line about a listed item that names its calendar event links them, as a new item does.
        if (s.event) await linkEvent(mem.db, target, s.event);
        return apply(mem.db, lineOf(m), foundOf({ ...s, item: target }), opts.now);
      }
      const id = await keep(
        mem.db,
        lineAs(m, 'promise', 'your AI read it'),
        { ...s, item: target },
        opts.now
      );
      // A yes that took the ask on: the job's title is read again from it.
      if (id && s.title) await attach(mem.db, id, lineOf(m), { title: s.title }, opts.now);
      return id;
    }
    if (target || !s.keep || !s.kind) return null;
    // Who it is for, as the AI read it: an ask or a problem report for someone else is no item.
    const c = { ...lineAs(m, s.kind, 'your AI read it'), aim: aimFor(m, s) };
    if (!aimedOnly([c], c.aim).length) return null;
    return keep(mem.db, c, s, opts.now);
  }

  // In time order, so the item an earlier line makes is there when a later line is about it.
  // A line waiting for another try, or left to the reader on this Mac, is not kept here.
  for (const x of inputs) {
    if (!read.has(x.msg.id) || waits.has(x.msg.id)) continue;
    const id = await keepOne(x.msg);
    if (id) made.set(x.msg, id);
  }
  return read;
}

/** Who a line the sorter read is for, as the row keeps it. */
function aimFor(m: Msg, s: SorterResult): Aim {
  if (m.fromMe) return 'direct';
  if (s.for === 'someone_else') return 'none';
  if (s.for === 'everyone') return 'everyone';
  return 'direct';
}

/**
 * The reader on this Mac, for lines no AI read: with sorting off, or after a sort's last failed
 * try. The ask head says whether someone's line asks the user something and whether the user's
 * own line promises something; the link check flags a scam. Nothing reads a yes, a done or a date:
 * the card has buttons and a picker. A line that moves or calls off a plan (`moved`,
 * `called_off`) asks about the open plans in its conversation (`noticeChanges`). With no head for
 * the model in use, only the link check reads.
 */
export async function readOnMac(db: Db, lines: Msg[], now: Date): Promise<void> {
  if (!lines.length) return;
  const reads = await readAsks(lines.map((m) => m.text.trim()));
  const names = await ownerNames();
  for (const [i, m] of lines.entries()) {
    // Every line read: the server's thread is given back as it goes.
    await breathe();
    // A link from someone the user does not know is never an ask (decision 16 of round 2).
    const known = m.fromMe || !LINK.test(m.text) ? undefined : await knowsSender(db, m);
    const found = candidates(m, reads[i], known);
    if (!found.length) continue;
    const asks = found.some((c) => c.kind === 'ask' || c.kind === 'support');
    const aim = asks
      ? aimOf(m, {
          names,
          replyToMine: m.group ? await replyToMine(db, m) : false,
          ...(m.app === 'Mail' ? { dealtWith: await dealtWith(db, m) } : {})
        })
      : 'direct';
    for (const c of aimedOnly(found, aim)) await keep(db, c, undefined, now);
  }
  await noticeChanges(
    db,
    lines.flatMap((m, i) => (reads[i] ? [{ msg: m, read: reads[i] }] : []))
  );
}

/**
 * Whether the user knows who sent a line, by handle, never by words: Contacts has them
 * (`Msg.contact`), or the user told Uuli who they are (a role told or set on the People page).
 */
async function knowsSender(db: Db, m: Msg): Promise<boolean> {
  if (m.contact) return true;
  const person = await personOfMessage(db, m.id).catch(() => null);
  if (!person?.startsWith('e:')) return false;
  const role = await roleOf(person as `e:${string}`).catch(() => null);
  return role?.from === 'told' || role?.from === 'people-page';
}

/** When a line was sent, in milliseconds. */
const timeOf = (m: Msg): number => new Date(m.at).getTime();

/** A watcher's line as the one path reads it. */
const lineOf = (m: Msg): ListLine => ({
  id: m.id,
  text: m.text,
  at: m.at,
  fromMe: m.fromMe,
  who: m.fromMe ? null : (m.sender ?? m.conversationName ?? null),
  source: m.app === 'Mail' ? 'mail' : 'message',
  conversation: m.conversation
});

/** What the AI said, as step 1's finding. */
const foundOf = (s: SorterResult): Found => ({
  item: s.item ?? null,
  ...(s.keep ? {} : { none: true as const }),
  ...(s.status ? { status: s.status } : {}),
  title: s.title ?? null,
  due: s.due ?? undefined,
  kind: s.kind,
  ...(s.holder ? { holder: s.holder } : {}),
  ...(s.answer ? { answer: s.answer } : {}),
  ...(s.doubt ? { doubt: s.doubt } : {}),
  by: 'ai'
});

/** Whether a line is an inline reply to the user's own message, by its id. */
async function replyToMine(db: Db, msg: Msg): Promise<boolean> {
  if (!msg.replyTo) return false;
  const r = await db.query(`select 1 from moments where id = $1 and from_me`, [msg.replyTo]);
  return r.rows.length > 0;
}

/**
 * Whether the user deals with a mail's sender: Contacts knows them, or the user has written to
 * them (a mail sent to that address, a line of theirs in the same conversation).
 */
export async function dealtWith(db: Db, msg: Msg): Promise<boolean> {
  if (msg.contact) return true;
  const r = await db.query(`select 1 from moments where conversation = $1 and from_me limit 1`, [
    msg.conversation
  ]);
  return r.rows.length > 0;
}

async function run(events: LoggedEvent[], now: Date): Promise<void> {
  const watch = await collectingState(now);
  if (!watch) return;
  const db = (await memory()).db;
  // A message the old watcher already read or skipped is not kept.
  const readBefore = await readBeforeUpdate('watch');
  await readLines(
    linesOf(events.filter((e) => (e.kind === 'message' || e.kind === 'alert') && !readBefore(e))),
    now,
    { aiSort: watch.aiSort }
  );
  // The calendar as it stands, a move a message settled in counted, never the raw read alone:
  // the list and "Your calendar" read one time (2026-12-08_the-list-and-the-calendar-read-one-time.md).
  await refresh(db, await calendarForList(db, now), now);
  if (events.some((e) => e.kind === 'message' || e.kind === 'alert')) listUpdated();
}

/** Log events as the list reads them: messages and mail, never bulk, a mail as one line. */
function linesOf(events: UuliEvent[]): Msg[] {
  return (
    events
      .map(messageOf)
      // A newsletter or a shop's mail asks nothing of the user: it is never an ask or a promise.
      .filter((m): m is Msg => m !== null && !m.bulk)
      // A mail is read as one line: its subject, then its first words as written.
      .map(mailAsLine)
  );
}

/**
 * The lines the list reads: all but those from a place the user said to stop listing from
 * (`watch/muted.ts`), which make no list item and are not sent to the sorter. The link check still
 * reads a muted place's lines on this Mac, so a scam there is still warned of.
 */
export async function listedLines(db: Db, msgs: Msg[], now: Date): Promise<Msg[]> {
  const muted = await mutedKeys();
  if (!muted.size) return msgs;
  const isMuted = (m: Msg) => muted.has(placeKey(m.app, m.conversation));
  for (const m of msgs.filter(isMuted)) {
    const flagged = scamCheck(m) ? candidates(m) : [];
    if (flagged.length) await keep(db, flagged[0], undefined, now);
  }
  return msgs.filter((m) => !isMuted(m));
}

/**
 * Puts the lines' asks, promises and plans on the list, and lets later lines change or finish
 * what is there. Only lines from the last day go: one older (a catch-up read) makes nothing, since
 * nothing reads a date from its words. With sorting on, the user's AI reads them all; what it did
 * not read, the reader on this Mac does. `tries` is how many sort calls already failed on them;
 * `context` adds earlier lines of their conversations for the sorter to read before each.
 */
async function readLines(
  msgs: Msg[],
  now: Date,
  opts: { aiSort: boolean; tries?: number; context?: Msg[] }
): Promise<void> {
  const mem = await memory();
  const db = mem.db;
  // The first read is saved before the processors run, so on it the cut-off is a day before now.
  const cutoff = ((await firstReadAt('messages')) ?? now).getTime() - DAY_MS;
  const lastDay = await listedLines(
    db,
    msgs.filter((m) => new Date(m.at).getTime() >= cutoff),
    now
  );
  const agent = opts.aiSort ? (await mem.getSetting<AccessChoice>('access'))?.agent : undefined;
  // Interactive reveals need message passages, but the list can wait for playback.
  // Store only event IDs. The normal retry path rechecks access and skips discarded moments.
  if (agent && lastDay.length && opts.tries === undefined && revealPlaying()) {
    await waitForSort(lastDay.map(eventIdOf), 0);
    return;
  }
  // A quick read can split two consecutive texts. Supply recent preceding lines from
  // the same allowed place as context only. Never present them as new work a second time.
  let context = opts.context ?? [];
  if (agent && lastDay.length && !opts.context) {
    const places = new Set(lastDay.map((m) => placeKey(m.app, m.conversation)));
    const ids = new Set(lastDay.map(eventIdOf));
    const from = new Date(now.getTime() - 120_000);
    const recent = await linesBack(db, [], {
      conversations: [...new Set(lastDay.map((m) => m.conversation))],
      from
    });
    context = recent.filter(
      (m) => places.has(placeKey(m.app, m.conversation)) && !ids.has(eventIdOf(m))
    );
  }
  const read = agent
    ? await sortLines(lastDay, {
        agent,
        context: [...context, ...lastDay].sort((x, y) => x.at.localeCompare(y.at)),
        now,
        tries: opts.tries ?? 0
      })
    : new Set<string>();
  await readOnMac(
    db,
    lastDay.filter((m) => !read.has(m.id)),
    now
  );
  // A message that moves or calls off an event: newer than the calendar entry it contradicts.
  await noticeMovedEvents(db, msgs, now).catch((e: unknown) =>
    console.error('uuli: the messages that move events could not be read', e)
  );
}

/** Queues deferred or failed lines by event ID for the next available turn (`retrySorts`). */
async function waitForSort(ids: string[], tries: number): Promise<void> {
  const mem = await memory();
  const queued = (await mem.getSetting<RetryBatch[]>(RETRY_SETTING)) ?? [];
  await mem.setSetting(RETRY_SETTING, [...queued, { ids: [...new Set(ids)], tries }]);
}

/** How far back the sorter reads a waiting line's conversation for the lines before it. */
const BEFORE_MS = DAY_MS;

/**
 * Each sweep: the lines a failed sort call left go to the sorter again, in smaller batches, each
 * call its own gate and ledger row; after `SORT_TRIES` failed calls the reader on this Mac reads
 * them.
 * Their text comes back from the day's moments (the log keeps none once read); a line the user
 * discarded since is not read again. Waits while Uuli is not noting the day.
 */
export async function retrySorts(now = new Date()): Promise<void> {
  if (revealPlaying()) return;
  const mem = await memory();
  if (!((await mem.getSetting<RetryBatch[]>(RETRY_SETTING)) ?? []).length) return;
  const watch = await collectingState(now);
  if (!watch) return;
  await inLogTurn(() =>
    backgroundWork(async () => {
      // Read in the log's turn, so a batch a processor adds meanwhile is never lost.
      const queued = (await mem.getSetting<RetryBatch[]>(RETRY_SETTING)) ?? [];
      for (const batch of queued) {
        if (revealPlaying()) return;
        const access = await mem.getSetting<AccessChoice>('access');
        if (watch.aiSort && access?.agent && backgroundPaused(access.agent)) return;
        const allowed = (m: Msg) =>
          (m.app === 'Mail' ? access?.deep?.mail : access?.deep?.messages) === true;
        const lines = (await linesBack(mem.db, batch.ids)).filter(allowed);
        if (lines.length) {
          const first = Math.min(...lines.map((m) => new Date(m.at).getTime()));
          const ids = new Set(lines.map((m) => m.id));
          const before = (
            await linesBack(mem.db, [], {
              conversations: [...new Set(lines.map((m) => m.conversation))],
              from: new Date(first - BEFORE_MS)
            })
          ).filter((m) => allowed(m) && !ids.has(m.id));
          await readLines(lines, now, {
            aiSort: watch.aiSort,
            tries: batch.tries,
            context: before
          });
          listUpdated();
        }
        // Remove only the finished batch. An interrupted app keeps the rest, including any
        // smaller retry batches appended by sortLines while this turn owns the log.
        const remaining = (await mem.getSetting<RetryBatch[]>(RETRY_SETTING)) ?? [];
        await mem.setSetting(RETRY_SETTING, remaining.slice(1));
      }
    })
  );
}

/**
 * Log events as lines again, with their text from the day's moments: those named by id, or every
 * message and mail in `conversations` since `from`. A line with no moment left gives none.
 */
async function linesBack(
  db: Db,
  ids: string[],
  near?: { conversations: string[]; from: Date }
): Promise<Msg[]> {
  const r = await db.query<{ id: string; at: Date; body: UuliEvent['body']; text: string | null }>(
    `select e.id, e.at, e.body,
       (select detail from moments where id = case when e.id like 'mail:%' then e.id
          else substr(e.id, length('messages:') + 1) end) as text
     from events e
     where e.kind in ('message', 'alert')
       and ${near ? `e.body->>'conversation' = any($1::text[]) and e.at >= $2` : `e.id = any($1::text[])`}
     order by e.seq`,
    near ? [near.conversations, near.from.toISOString()] : [ids]
  );
  return linesOf(
    r.rows.flatMap((row) =>
      typeof row.text === 'string'
        ? [
            {
              id: row.id as UuliEvent['id'],
              at: new Date(row.at).toISOString(),
              seen: new Date(row.at).toISOString(),
              source: '',
              kind: '',
              handles: [],
              body: { ...row.body, text: row.text }
            }
          ]
        : []
    )
  );
}

/** The list. Listed after the moments processor: `keep` reads the moment before a promise. */
export const commitments: CoreProcessor = {
  id: 'uuli.commitments',
  listens: ['message', 'alert', 'calendar-event'],
  active: async (now) => (await collectingState(now)) !== null,
  run
};
