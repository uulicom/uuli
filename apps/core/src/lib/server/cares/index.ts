// Works out what the user seems to care about and saves it, at most every 30 minutes (from the
// sweep and the What matters page). Local only: message metadata, app time and topics.
// Why: docs/decisions/2026-11-25_what-you-care-about.md.
import { DAY_MS } from '@uuli/contract';
import { backgroundWork, breathe, memory, type Memory } from '@uuli/memory';
import { appKind } from '../apptime/kinds.ts';
import { appSpans } from '../apptime/history.ts';
import { answers, preferences, savePreferences } from '../knowyou/index.ts';
import { roleKind, roles, type Role } from '../people.ts';
import { timeRead } from '../timing.ts';
import { peopleCares, timeCares, topicCares, type MsgSignal, type TopicSignal } from './infer.ts';
import { syncInferred } from './store.ts';

const EVERY_MS = 30 * 60_000;
const g = globalThis as unknown as { uuliCares?: { at: number; running?: Promise<number> } };

/**
 * What a name is to the user as a People-page kind, from the person's one relation slot (`roles`,
 * never a first name that could be someone else's), when it keeps one. Nothing when the People page
 * and what they told Uuli disagree.
 */
async function relations(): Promise<(name: string) => string | undefined> {
  const roleOf = await roles().catch(() => (): Role => ({}));
  return (name) => {
    const role = roleOf(name);
    if (role.me || role.unsure) return undefined;
    return roleKind(role);
  };
}

const MESSAGE_PAGE = 1024;

interface MessageRow {
  seq: number;
  at: Date;
  conversation: unknown;
  fromMe: unknown;
  group: unknown;
  name: unknown;
  sender: unknown;
}

/**
 * Read only the message metadata the rules need. Bound the scan at the current end of the log
 * and give other reads a turn between pages, including during a long first sweep.
 */
async function messageSignals(mem: Memory, from: Date): Promise<MsgSignal[]> {
  const head = await mem.headSeq();
  const msgs: MsgSignal[] = [];
  let after = 0;
  while (after < head) {
    const { rows } = await mem.db.query<MessageRow>(
      `select seq, at, body->'conversation' as conversation, body->'fromMe' as "fromMe",
         body->'group' as "group", body->'conversationName' as name, body->'sender' as sender
       from events where kind = 'message' and (source = 'messages' or starts_with(source, 'messages.'))
         and at >= $1 and seq > $2 and seq <= $3 order by seq limit $4`,
      [from.toISOString(), after, head, MESSAGE_PAGE]
    );
    for (const m of rows) {
      if (m.group === true || typeof m.conversation !== 'string' || typeof m.fromMe !== 'boolean')
        continue;
      const name =
        typeof m.name === 'string'
          ? m.name
          : !m.fromMe && typeof m.sender === 'string'
            ? m.sender
            : undefined;
      msgs.push({
        at: m.at.getTime(),
        conversation: m.conversation,
        fromMe: m.fromMe,
        group: false,
        ...(name ? { name } : {})
      });
    }
    if (rows.length < MESSAGE_PAGE) break;
    after = rows[rows.length - 1].seq;
    await breathe();
  }
  return msgs;
}

/** Works out the cares and the answers' preferences again and saves them. Returns the count. */
export async function inferCares(now = new Date()): Promise<number> {
  const mem = await memory();
  const t = now.getTime();
  const msgs = await messageSignals(mem, new Date(t - 90 * DAY_MS));
  const people = peopleCares(msgs, t, await relations());

  const from = new Date(t - 28 * DAY_MS);
  const { spans } = await appSpans(from, now, now).catch(() => ({ spans: [] }));
  const time = timeCares(
    spans.map((s) => ({ kind: appKind(s.app), start: s.start, end: s.end })),
    from.getTime(),
    t
  );

  const topics = await mem.db.query<TopicSignal>(
    `select id, label, bucket, weight from nodes where type = 'topic' and not hidden
       and not coalesce((facts->>'unnamed')::boolean, false)
     order by weight desc limit 40`
  );
  const found = [...people, ...time, ...topicCares(topics.rows)];
  await syncInferred(found, now);
  await savePreferences(preferences(await answers()), now);
  return found.length;
}

/** `inferCares`, at most every 30 minutes and one at a time. */
export async function refreshCares(now = new Date(), force = false): Promise<void> {
  const state = (g.uuliCares ??= { at: 0 });
  if (state.running) {
    await state.running;
    return;
  }
  if (!force && now.getTime() - state.at < EVERY_MS) return;
  state.at = now.getTime();
  state.running = timeRead('cares.refresh', () => backgroundWork(() => inferCares(now)))
    .catch((e) => {
      console.error('uuli: reading what matters failed', e);
      return 0;
    })
    .finally(() => (state.running = undefined));
  await state.running;
}
