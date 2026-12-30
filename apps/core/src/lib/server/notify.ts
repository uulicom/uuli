// Mac notifications, the core's half: which promises a silent banner may name. On by default, at
// most the daily cap, only promises marked due soon whose due ends within a day, never in protected
// time. A banner may be seen by others, so it adds the promise's words only when the user wrote
// them, and gives none for words the never-say rules hold. The shell posts it; nothing leaves.
import { dayOf, dueFrom, userDayStart, type AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { sortingAlert, sortingStalled } from './ai/health.ts';
import { judgedOf, openMatcher } from './gate/match.ts';
import { orderList } from './order/index.ts';
import { dueEndsSoon } from './order/rank.ts';
import { visibleName } from './organize/plan.ts';
import { titleIsUsersOwn } from './watch/context.ts';
import { watchState } from './watch/state.ts';

/** The setting's key: the user's choice and what was told today, each saved apart. */
const SETTING = 'notices';

/** Settings, "Notify me when a promise is due soon": whether, and at most how many a day. */
export interface NoticesChoice {
  on: boolean;
  cap: number;
}

/** On until the user turns it off: a banner sends nothing, and names only the user's own words. */
const NOTICES_DEFAULT: NoticesChoice = { on: true, cap: 3 };

/** The daily caps the switch offers. */
export const NOTICE_CAPS: readonly number[] = [1, 2, 3, 5, 10];

/** The last banner's user day, that day's count, and the promises named (so none is told twice). */
interface Told {
  day: string;
  count: number;
  told: string[];
}

type Stored = Partial<NoticesChoice & Told>;

/** One banner as the shell posts it. Always silent: a banner never plays a sound. */
export interface Banner {
  title: string;
  /** The promise in the user's own words, or null when they did not write it. */
  body: string | null;
  silent: true;
}

/** A banner and the promise it is for. */
export interface Notice extends Banner {
  id: string;
}

export const NOTICE_LINE = 'A promise is due soon.';

const stored = async (): Promise<Stored> =>
  (await (await memory()).getSetting<Stored>(SETTING)) ?? {};

const choiceOf = (s: Stored): NoticesChoice => ({
  on: s.on ?? NOTICES_DEFAULT.on,
  cap: s.cap ?? NOTICES_DEFAULT.cap
});

/** The user's choice as stored, with the default for what was never saved. */
export async function noticesChoice(): Promise<NoticesChoice> {
  return choiceOf(await stored());
}

/** Saves only the fields given, so the switch never overwrites the banner count. */
export async function setNoticesChoice(choice: Partial<NoticesChoice>): Promise<void> {
  await (await memory()).mergeSetting(SETTING, choice);
}

const dayAt = (now: Date) => dayOf(userDayStart(now));

const toldToday = (s: Stored, now: Date) => (s.day === dayAt(now) ? (s.count ?? 0) : 0);

/** The banners due now and the promises marked due soon, from one read of the order. */
async function pick(s: Stored, now: Date): Promise<{ notices: Notice[]; marked: string[] }> {
  const { on, cap } = choiceOf(s);
  const left = cap - toldToday(s, now);
  if (!on || left <= 0) return { notices: [], marked: [] };
  const { open, ordered } = await orderList(now);
  const rows = new Map(open.map((k) => [k.id, k]));
  const due = ordered.items.flatMap((p) => {
    const k = rows.get(p.id);
    const kept = k ? dueFrom(k.due, k.due_day) : null;
    return p.mark === 'due-soon' && k?.kind === 'promise' && kept && dueEndsSoon(kept, now)
      ? [{ p, k }]
      : [];
  });
  const marked = due.map(({ p }) => p.id);
  // Protected time is unknown when the picture could not be read, so nothing is told then.
  if (ordered.protected !== null || ordered.partial.includes('picture'))
    return { notices: [], marked };
  const told = new Set(s.told ?? []);
  const fresh = due.filter(({ p }) => p.held === null && !told.has(p.id));
  if (fresh.length === 0) return { notices: [], marked };
  const verdicts = await (await openMatcher()).judge(fresh.map(({ k }) => judgedOf(k.title)));
  const notices = fresh
    .filter((_, i) => verdicts[i] === null)
    .slice(0, left)
    .map(({ k }) => ({
      id: k.id,
      title: NOTICE_LINE,
      body: titleIsUsersOwn(k) ? visibleName(k.title) : null,
      silent: true as const
    }));
  return { notices, marked };
}

/** The banners due now, in order, within what today's cap leaves. */
export async function noticesDue(now = new Date()): Promise<Notice[]> {
  return (await pick(await stored(), now)).notices;
}

/** One poll at a time, so two never both take the cap's last place. */
let queue: Promise<unknown> = Promise.resolve();
/** The last sorting-stall outage notified in this process, so one outage notifies at most once. */
let notifiedStallId: string | null = null;

/**
 * The one banner this poll gets, or null, counted against today's cap. A named promise is
 * forgotten once no longer due soon, so a new date can be told. Also sends one silent alert per
 * outage when background sorting has been stopped for over an hour.
 */
export function nextNotice(now = new Date()): Promise<Banner | null> {
  const run = queue.then(async (): Promise<Banner | null> => {
    const s = await stored();
    if (choiceOf(s).on) {
      const mem = await memory();
      const access = await mem.getSetting<AccessChoice>('access');
      const stalled = sortingStalled(access, await watchState(), now.getTime());
      if (!stalled) {
        notifiedStallId = null;
      } else if (stalled.id !== notifiedStallId) {
        const { ordered } = await orderList(now);
        if (ordered.protected === null && !ordered.partial.includes('picture')) {
          notifiedStallId = stalled.id;
          const alert = sortingAlert(stalled);
          return { title: alert.title, body: alert.body, silent: true };
        }
      }
    }
    const { notices, marked } = await pick(s, now);
    const [first] = notices;
    if (!first) return null;
    const told: Told = {
      day: dayAt(now),
      count: toldToday(s, now) + 1,
      told: [...(s.told ?? []).filter((id) => marked.includes(id)), first.id]
    };
    await (await memory()).mergeSetting(SETTING, { ...told });
    return { title: first.title, body: first.body, silent: first.silent };
  });
  // A failed poll answers its own caller; the next poll still runs.
  queue = run.catch(() => undefined);
  return run;
}
