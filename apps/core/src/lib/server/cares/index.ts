// Works out what the user seems to care about and saves it, at most every 30 minutes (from the
// sweep and the What matters page). Local only: message metadata, app time and topics.
// Why: docs/decisions/2026-11-25_what-you-care-about.md.
import { DAY_MS } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { appKind } from '../apptime/kinds.ts';
import { appSpans } from '../apptime/history.ts';
import { answers, preferences, savePreferences } from '../knowyou/index.ts';
import { roleKind, roles, type Role } from '../people.ts';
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

/** One logged message as a signal: who, when, from whom. Its text is never read. */
function signal(e: { at: string; body: Record<string, unknown> }): MsgSignal | null {
  const b = e.body;
  if (typeof b.conversation !== 'string' || typeof b.fromMe !== 'boolean') return null;
  const name =
    typeof b.conversationName === 'string'
      ? b.conversationName
      : !b.fromMe && typeof b.sender === 'string'
        ? b.sender
        : undefined;
  return {
    at: new Date(e.at).getTime(),
    conversation: b.conversation,
    fromMe: b.fromMe,
    group: b.group === true,
    ...(name ? { name } : {})
  };
}

/** Works out the cares and the answers' preferences again and saves them. Returns the count. */
export async function inferCares(now = new Date()): Promise<number> {
  const mem = await memory();
  const t = now.getTime();
  const events = await mem.events({
    sources: ['messages'],
    kinds: ['message'],
    from: new Date(t - 90 * DAY_MS).toISOString()
  });
  const msgs = events.flatMap((e) => signal(e as never) ?? []);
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
  state.running = inferCares(now)
    .catch((e) => {
      console.error('uuli: reading what matters failed', e);
      return 0;
    })
    .finally(() => (state.running = undefined));
  await state.running;
}
