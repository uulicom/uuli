// What a chat knows about the day and the list. It goes to the user's AI only because they asked,
// and every line passes the caller's gate first.
import {
  dayOf,
  dueEnd,
  dueFrom,
  dueDay,
  startOfDay,
  userDayBounds,
  type Day,
  type ItemSection
} from '@uuli/contract';
import { isAway } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import type { Place, Placed } from '#lib/keepers/order-types.ts';
import { answerOf, saidYesTo, sectionOfRow } from '#lib/keepers/item-state.ts';
import { canReady, owesReply } from '#lib/ready/lines.ts';
import { maySayClashTitle } from '../gate/calendar.ts';
import { EXITS, type Gate } from '../gate/index.ts';
import { orderList } from '../order/index.ts';
import { nameOut } from '../picture/effects.ts';
import type { Moment } from './moment.ts';
import { sayDay, type Keeper } from './keepers.ts';
import { dueSetMark } from './due-set.ts';
import { dueColumns, settledItems } from '../recall/truth-lines.ts';
import { here } from '../words.ts';

/** How each kind of item is said: the list's words for what it is. */
export const KIND: Record<string, string> = {
  ask: 'Asked of you',
  promise: 'You said you would',
  support: 'Problem reported',
  plan: 'Plan',
  remember: 'You asked Uuli to remember',
  scam: 'Looked like a scam'
};

const SURE: Record<string, string> = {
  heard: 'heard once',
  repeated: 'said more than once',
  confirmed: 'you confirmed it',
  'on-calendar': 'on your calendar'
};

/** The most list lines a chat carries. */
const LIST_LINES = 40;

/** A list item or a moment as the gate judges it. */
const asLine = (x: { title: string; detail: string | null }) => ({
  text: `${x.title} ${x.detail ?? ''}`
});

/**
 * Whether an item's title is the user's own words: `title_by` says they typed it, never judged
 * from the text. Only promises and Remembers count, so this check can only narrow what leaves.
 */
export function titleIsUsersOwn(k: Pick<Keeper, 'kind' | 'title_by'>): boolean {
  return k.title_by === 'you' && (k.kind === 'promise' || k.kind === 'remember');
}

/** Something the user asked Uuli to remember, in their own words, which only their own rules hold. */
const toldUuli = (k: Pick<Keeper, 'kind' | 'title_by'>): boolean =>
  k.kind === 'remember' && k.title_by === 'you';

/**
 * When a row is due, as `sayDay` says it from `now` ("Sat 5 Dec, 4 PM"), or null with no due:
 * always this one way, whatever the title says.
 */
export function sayDue(
  k: Pick<Keeper, 'due' | 'due_day'> & { title?: string | null },
  now: Date
): string | null {
  const due = dueFrom(k.due, k.due_day);
  return due ? sayDay(due, now) : null;
}

/** A list item as the gate judges it: its words, what it answered and the user's reply. */
const asItem = (k: Pick<Keeper, 'title' | 'detail' | 'reply'>) => ({
  text: `${k.title} ${k.detail ?? ''} ${k.reply ?? ''}`
});

/**
 * The day the user answered: ` on Mon 7 Dec`, so the AI reads "I'm passing tomorrow" from when
 * they said it, with the calendar it is given, never from the item's due. No day in the reply is
 * read here. Empty with no time kept.
 */
export function repliedOn(k: Pick<Keeper, 'reply' | 'reply_at'>, now: Date): string {
  const at = k.reply_at ? new Date(k.reply_at) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  return ` on ${sayDay({ day: dayOf(at) }, now)}`;
}

/**
 * What the user answered in the conversation, said after an item that is not their own line: their
 * reply in a slot, fenced as theirs ("You:"), like everything found
 * (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
 */
function answeredWith(k: Keeper, now: Date): { said: string; words: TheirWords } | null {
  const reply = k.reply?.trim();
  if (!reply || k.kind === 'promise' || k.kind === 'remember') return null;
  // Not a yes yet, as the one reader reads the answer: asked, maybe or no.
  const a = answerOf(k);
  const maybe = a === 'asked' || a === 'maybe' || a === 'no';
  return {
    said: `; you answered ${SLOT}${repliedOn(k, now)}${maybe ? ', not a yes yet' : ''}`,
    words: { who: null, words: reply.slice(0, 200), quoted: true, yours: true }
  };
}

/**
 * An item's title as fenced words, named by whose words they are (`title_by`), never by the item's
 * person alone: the person's own message carries their name; the user's own words go as theirs
 * (`yours`, "You:"); Uuli's own summary carries no name. So a reply the user wrote is never put in
 * the mouth of the person it went to.
 */
export function titleWords(k: Pick<Keeper, 'title' | 'who' | 'title_by'>): TheirWords {
  if (k.title_by === 'you') return { who: null, words: k.title, quoted: false, yours: true };
  return { who: k.title_by === 'them' ? k.who : null, words: k.title, quoted: false };
}

/**
 * The newest line that said a plan may have changed, as the item's history keeps it ("Dana Iyer
 * may have changed it: \"Venue moved to Sintra\""), so a chat reads what changed and not only
 * that it may have: such a plan is marked to check with their line
 * (docs/decisions/2026-12-06_a-later-line-from-them-asks-before-it-clears.md). The words keep
 * their speaker: the item's person only when they wrote it, the user's own as theirs.
 */
export function changedWords(k: Pick<Keeper, 'status' | 'history' | 'who'>): TheirWords | null {
  if (k.status !== 'maybe-changed') return null;
  for (const h of [...k.history].reverse()) {
    const m = /^(.*) may have changed it: "([\s\S]*)"$/.exec(h.change);
    if (!m || !m[2].trim()) continue;
    if (m[1] === 'You') return { who: null, words: m[2], quoted: true, yours: true };
    return { who: k.who && m[1] === k.who ? k.who : null, words: m[2], quoted: true };
  }
  return null;
}

/** The question Uuli has about an item, said to the AI so it asks rather than guesses. */
function doubtOf(k: Keeper): string {
  if (!k.ask_again) return '';
  const last = [...k.history].reverse().find((h) => h.doubt);
  if (last?.doubt === 'day') return `. Day unclear, so ask them: ${last.change}`;
  if (last?.doubt === 'done') return '. It may be done already, from a later message; ask them';
  return '';
}

/** A plan whose time has ended: something that happened, never one to put on a day ahead. */
const over = (k: Pick<Keeper, 'kind' | 'due' | 'due_day'>, now: Date): boolean => {
  const due = dueFrom(k.due, k.due_day);
  return k.kind === 'plan' && !!due && dueEnd(due) <= now;
};

/**
 * The buttons an item has on Your list that an answer may send them to, and what each does, so a
 * chat never names one the item lacks. Empty when it has none of them.
 */
export function buttonsOf(k: Keeper, p: Pick<Placed, 'section'>, now = new Date()): string {
  const ready = p.section !== 'dates' && p.section !== 'scam' && k.kind !== 'plan' && canReady(k);
  const calendar =
    k.kind === 'plan' &&
    !!dueFrom(k.due, k.due_day) &&
    !over(k, now) &&
    k.confidence !== 'on-calendar' &&
    !k.event_ref;
  const said = [
    ...(ready
      ? [
          owesReply(k)
            ? 'Get it ready (writes a reply to send)'
            : 'Get it ready (makes a plan, checklist or payment note, not a message)'
        ]
      : []),
    ...(calendar ? ['Add to Calendar'] : [])
  ];
  return said.length ? `. Buttons: ${said.join(', ')}` : '';
}

/** One heading per place, in the order the list is read. */
export const PLACE_HEADING = {
  now: 'Now',
  today: 'Today',
  wait: 'Can wait',
  quiet: 'Kept quiet (Uuli is sure it does not need them)',
  apart: 'Set apart from the work'
} satisfies Record<Place, string>;

/**
 * Someone else's words, kept apart from their line: they leave only as the gate's fenced part
 * (`recallParts`), never inline. `quoted`: a message's words read in quotes, a title bare.
 */
export interface TheirWords {
  who: string | null;
  words: string;
  quoted: boolean;
  /** The user's own words, fenced as theirs ("You:"), never under another person's name. */
  yours?: true;
}

/**
 * Where someone else's words stand in their line, one slot per `theirs` entry in order. A
 * private-use character, so no keyword matches it and the embedder drops it; never `\u0000` or
 * `\u0001`, which the gate's verdict key uses.
 */
export const SLOT = '';

/** A line that may hold someone else's words in slots: a list row, an hour, a recalled line. */
export interface SlottedLine {
  text: string;
  theirs?: TheirWords[];
}

/** The line with each slot filled, in order, by `fill` of its entry in `theirs`. */
export const fillSlots = (line: SlottedLine, fill: (t: TheirWords) => string): string => {
  const theirs = line.theirs ?? [];
  let i = 0;
  return line.text.replaceAll(SLOT, () => {
    const t = theirs[i++];
    return t ? fill(t) : '';
  });
};

/** The line with their words inline, for readers that never send it (the eval, `roomOf`). */
export const withTheirWords = (line: SlottedLine): string =>
  fillSlots(line, (t) => (t.quoted ? `"${t.words}"` : t.words));

/** Whether lines for this gate carry others' words in slots: `withText` on a fencing exit. */
export const fencesTheirs = (gate: Gate, withText: boolean): boolean =>
  withText && EXITS[gate.exit].theirs === 'fence';

/** One list line as a prompt gets it: a heading, or an item naming its heading in `under`. */
export interface ListRow extends SlottedLine {
  /** The item's id, so a chat's note can close the one it finished. None on a heading. */
  id?: string;
  /** Something the user asked Uuli to remember, in their own words: only their own rules hold it. */
  mine?: true;
  under?: string;
  /** The item's section, from its state (`sectionOf`), as every screen sorts it. */
  section?: ItemSection;
  /** The day a dated item is due (`dueDay`). */
  day?: Day;
  /** The item as a ref (`item:<id>`), for the chat's working set. */
  refs?: string[];
}

/** Places whose why line helps the AI weigh what to do first. Elsewhere only a clash is said. */
const WHY_PLACES: readonly Place[] = ['now', 'today'];

/**
 * The open list in the one order (`orderList`), up to `LIST_LINES` items under place headings,
 * each through the gate; a held item's place goes to the next. Items name their heading and due
 * day. Others' titles go in `theirs`. A why goes only on Now or Today items or with a clash, its
 * name parts hidden where names may not go (`nameOut`: the gate's namer misses first names).
 */
export async function keepersContext(
  /** The caller's exit, opened before it asks: what it holds is that call's count. */
  gate: Gate,
  /** False when the list goes to an AI with tools or over MCP: others' titles stay out. */
  withText = true,
  /** When the list is read: where each item sits, and its due words, count from it. */
  now = new Date()
): Promise<{ rows: ListRow[]; held: string[]; heldText: string[]; unread: number }> {
  const { open, ordered } = await orderList(now, { eventTitles: maySayClashTitle(gate) });
  // Each item as it stands now (the truth layer): status, due and who does it after settling, and
  // a note for what is open or told beside the list's own value. One no longer open is not sent.
  const settled = await settledItems(
    open.map((k) => k.id),
    now
  );
  const rowOf = new Map(
    open.flatMap((k): [string, Keeper & { notes?: string }][] => {
      const s = settled.get(k.id);
      if (!s) return [[k.id, k]];
      if (s.status !== 'open') return [];
      const { due, due_day } = dueColumns(s.due);
      return [
        [
          k.id,
          {
            ...k,
            due,
            due_day,
            committed: s.yours ?? k.committed,
            notes: s.notes
          }
        ]
      ];
    })
  );
  // What Uuli is not sure is the user's is on Your list for them to judge, never in what an AI
  // hears as their list.
  const items = ordered.items.flatMap((p) => {
    const k = rowOf.get(p.id);
    return k && p.section !== 'unsure' ? [{ k, p }] : [];
  });
  const kept: typeof items = [];
  // The category of each item the rules held, so the AI hears the list is not whole, and its words,
  // only to judge on the Mac whether it bears on the question (`heldMatters`).
  const held: string[] = [];
  const heldText: string[] = [];
  let next = 0;
  while (kept.length < LIST_LINES && next < items.length) {
    const batch = items.slice(next, next + LIST_LINES - kept.length);
    next += batch.length;
    // Who asked is a handle, so a rule naming a person holds their items too.
    const sifted = await gate.sift(
      batch.map((x) => ({
        ...x,
        ...asItem(x.k),
        ...(x.k.who ? { handles: [x.k.who] } : {}),
        ...(toldUuli(x.k) ? { mine: true as const } : {})
      }))
    );
    kept.push(...sifted.kept);
    held.push(...sifted.held.map((h) => h.category));
    heldText.push(...sifted.held.map((h) => h.line.text));
  }
  const whyOk = new Set(
    (
      await gate.keep(
        kept.flatMap(({ p }) =>
          p.why && (WHY_PLACES.includes(p.place) || p.clash)
            ? [{ id: p.id, text: p.why, whole: p.whyWhole }]
            : []
        )
      )
    ).map((w) => w.id)
  );
  const fenced = fencesTheirs(gate, withText);
  // Only an answer read in Uuli may send them to a button; an AI over MCP has none.
  const onScreen = !gate.exit.startsWith('mcp:');
  const said: ListRow[] = [];
  let place: Place | null = null;
  for (const { k, p } of kept) {
    if (p.place !== place) said.push({ text: `${PLACE_HEADING[p.place]}:` });
    place = p.place;
    // Their yes to someone's ask, as the one reader reads the answer (`saidYesTo`).
    const took = saidYesTo(k);
    const who = k.who ? gate.name(k.who) : null;
    // The person goes on the item's own line, so the AI never guesses whose it is.
    const base = took
      ? `You said you would (${who ?? 'someone'} asked)`
      : `${KIND[k.kind] ?? k.kind}${who ? `, ${k.kind === 'promise' ? 'to' : 'from'} ${who}` : ''}`;
    // Waiting on them is the item's state: the user did their part and waits on someone.
    const waits = k.waiting_on ?? null;
    const label =
      waits === null ? base : `${base}, now waiting on ${waits ? gate.name(waits) : 'them'}`;
    const own = titleIsUsersOwn(k);
    const theirs = fenced && !own;
    // The user's own promise says what it answered, fenced: "I'll bring it Sunday" means nothing alone.
    const answered = fenced && own && k.kind === 'promise' && !!k.detail?.trim();
    const what = own
      ? `: ${k.title}${answered ? ` (answering ${SLOT})` : ''}`
      : theirs
        ? `: ${SLOT}`
        : '';
    // The title sits right before the date only when it is shown, so only then can it name the day.
    const when = sayDue(what ? k : { due: k.due, due_day: k.due_day }, now);
    const sure =
      k.status === 'maybe-changed' ? 'may have changed' : (SURE[k.confidence] ?? k.confidence);
    const due = dueFrom(k.due, k.due_day);
    const change = fenced ? changedWords(k) : null;
    const reply = withText ? answeredWith(k, now) : null;
    const theirWords = [
      ...(theirs ? [titleWords(k)] : []),
      ...(answered ? [{ who: k.who, words: k.detail!.slice(0, 300), quoted: true }] : []),
      ...(reply ? [reply.words] : []),
      ...(change ? [change] : [])
    ];
    said.push({
      id: k.id,
      refs: [`item:${k.id}`],
      under: PLACE_HEADING[p.place],
      section: sectionOfRow(k),
      ...(due ? { day: dueDay(due) } : {}),
      text: `${label}${what}${when ? `, ${when}${dueSetMark(k)}${over(k, now) ? ', already over' : ''}` : ''}${k.notes ?? ''}${reply?.said ?? ''} (${k.app ?? 'Uuli'}; ${sure}; noted ${dayOf(new Date(k.found))})${change ? `. Since then, a later message said: ${SLOT}` : ''}${doubtOf(k)}${whyOk.has(k.id) ? `. Why: ${nameOut(p.why, k.who, gate.name)}` : ''}${onScreen ? buttonsOf(k, p, now) : ''}`,
      ...(theirWords.length ? { theirs: theirWords } : {}),
      ...(toldUuli(k) ? { mine: true as const } : {})
    });
  }
  // The open items past the cap were never read, for a chat's debug trace (`recall/trace.ts`).
  return { rows: said, held, heldText, unread: items.length - next };
}

/** Apps where other people write the window title (an email subject, a chat). */
const CHAT_APPS =
  /\b(mail|outlook|slack|messages|whatsapp|teams|discord|signal|telegram|messenger)\b/i;

/** Browser tabs whose title is someone else's subject line. */
const WEBMAIL = /\b(gmail|inbox|outlook|superhuman|fastmail|proton mail|yahoo mail)\b/i;

/** The project a file is in: "~/code/acme/web/src/x.ts" to "acme/web". */
function projectOf(path: string): string {
  const parts = path.replace(/^~\//, '').split('/').filter(Boolean);
  const skip = new Set([
    'gitroot',
    'repositories',
    'Documents',
    'Desktop',
    'Downloads',
    'src',
    'lib',
    'Code',
    'code'
  ]);
  const kept = parts.slice(0, -1).filter((p) => !skip.has(p));
  return kept.slice(0, 2).join('/') || parts[0] || 'a folder';
}

/** One hour of a day as Uuli noted it, with no bullet: "09:00 Warp for 40 min (in front: ...)". */
export interface DayHour {
  hour: number;
  text: string;
  /** Titles of events someone else organised: they leave only as the gate's invite part. */
  invites: string[];
  /** Others' window titles and each conversation's last words someone else wrote, in slot order. */
  theirs: TheirWords[];
}

/** A day as a chat gets it: its heading, then one line per hour Uuli noted anything in. */
export interface DayBlock {
  heading: string;
  hours: DayHour[];
  /** The whole day in one line ("From 08:40 to 23:10; most time in ..."), or null for none. */
  summary: string | null;
  /** How many moments the day kept after the gate. */
  moments: number;
  /** How many calendar events those moments carry. */
  events: number;
}

/**
 * How much of each hour a day's block carries: `full` for one day with room, `short` and then
 * `tight` when that does not fit its budget, `brief` (no window titles or words) for a day among
 * several or one too busy for the rest.
 */
export type DayDetail = 'full' | 'short' | 'tight' | 'brief';

const DETAIL: Record<
  DayDetail,
  {
    apps: number;
    windows: number;
    convs: number;
    said: number;
    sites: number;
    projects: number;
    files: number;
  }
> = {
  full: { apps: 5, windows: 400, convs: 5, said: 140, sites: 8, projects: 4, files: 6 },
  short: { apps: 3, windows: 160, convs: 3, said: 90, sites: 4, projects: 3, files: 4 },
  tight: { apps: 3, windows: 70, convs: 2, said: 60, sites: 3, projects: 2, files: 3 },
  brief: { apps: 3, windows: 0, convs: 2, said: 0, sites: 3, projects: 2, files: 3 }
};

/** "2h 05m", "40m". */
const minutesSaid = (m: number) =>
  m >= 60
    ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`
    : `${Math.round(m)}m`;

const clockOf = (at: string) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * One user day's moments (4 AM to 4 AM) by hour, every moment through the gate first. Calendar
 * titles only where the gate carries them, invites apart. A conversation's last line: the user's
 * own inline, someone else's in `theirs`, a forwarded one nowhere. `d.hours` reads only that part,
 * and `d.detail` sets how much each hour carries.
 */
export async function dayContext(
  /** The caller's exit, opened before it asks: what it holds is that call's count. */
  gate: Gate,
  d: { day: Day; hours?: [number, number]; detail?: DayDetail },
  /** False when tools are on: message text stays out, so others' words cannot steer a tool. */
  withText = true,
  /** When the day is read: the day itself is `d.day`, never the clock's. */
  now = new Date()
): Promise<DayBlock> {
  const { from, to } = userDayBounds(d.day);
  const cap = DETAIL[d.detail ?? 'full'];
  const db = (await memory()).db;
  const r = await db.query<Moment>(`select * from moments where at >= $1 and at < $2 order by at`, [
    from.toISOString(),
    to.toISOString()
  ]);
  const part = d.hours;
  const asked = part
    ? r.rows.filter((m) => {
        const h = new Date(m.at).getHours();
        return h >= part[0] && h < part[1];
      })
    : r.rows;
  const kept = (
    await gate.keep(asked.map((m) => ({ m, ...asLine(m), ...(m.who ? { handles: [m.who] } : {}) })))
  ).map((x) => x.m);
  // Keyed by the instant each local hour starts: the day runs past midnight, and a clock change
  // can repeat an hour.
  const byHour = new Map<number, Moment[]>();
  for (const m of kept) {
    const t = new Date(m.at);
    const start = t.getTime() - (t.getMinutes() * 60 + t.getSeconds()) * 1000 - t.getMilliseconds();
    byHour.set(start, [...(byHour.get(start) ?? []), m]);
  }
  const hours: DayHour[] = [];
  const fenced = fencesTheirs(gate, withText);
  for (const [start, ms] of [...byHour].sort((a, b) => a[0] - b[0])) {
    const h = new Date(start).getHours();
    const parts: string[] = [];
    const theirs: TheirWords[] = [];
    // Time in front with window titles. Mail and chat titles are others' words: fenced or out.
    const focus = ms.filter((m) => m.kind === 'focus' && !isAway(m.app));
    const apps = new Map<string, { minutes: number; windows: WindowTitle[] }>();
    for (const f of focus) {
      const a = apps.get(f.app ?? '') ?? { minutes: 0, windows: [] };
      a.minutes += f.minutes ?? 0;
      const others = CHAT_APPS.test(f.app ?? '') || WEBMAIL.test(f.detail ?? '');
      if (f.detail && (!others || fenced)) a.windows.push({ text: f.detail, theirs: others });
      apps.set(f.app ?? '', a);
    }
    for (const [app, a] of [...apps]
      .sort((x, y) => y[1].minutes - x[1].minutes)
      .slice(0, cap.apps)) {
      const windows = windowsSaid(a.windows, cap.windows, theirs);
      parts.push(
        `${app} for ${Math.round(a.minutes)} min${windows ? ` (in front: ${windows})` : ''}`
      );
    }
    const agents = [
      ...new Set(ms.filter((x) => x.kind === 'agent').map((x) => x.detail ?? x.title))
    ];
    if (agents.length) parts.push(`AI coding sessions in ${agents.join(', ')}`);
    const convs = new Map<string, Moment[]>();
    for (const m of ms.filter((x) => x.kind === 'message' || x.kind === 'alert'))
      convs.set(`${m.app}|${m.conversation}`, [
        ...(convs.get(`${m.app}|${m.conversation}`) ?? []),
        m
      ]);
    for (const [, list] of [...convs]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, cap.convs)) {
      const last = list.at(-1)!;
      // The last line goes in its own fenced part, labelled by who sent it: the user's own as
      // theirs ("You:"), by the store's `from_me`, never by how it reads.
      const said = (last.detail ?? '').slice(0, cap.said);
      const own = withText && last.from_me && said;
      const fromThem = fenced && !last.from_me && said;
      if (own) theirs.push({ who: null, words: own, quoted: true, yours: true });
      if (fromThem) theirs.push({ who: last.who ?? last.title, words: fromThem, quoted: true });
      const words = own || fromThem ? `: ${SLOT}` : '';
      parts.push(
        `${list.length} message${list.length > 1 ? 's' : ''} (${gate.name(last.title)}, ${last.app})${words}`
      );
    }
    const sites = [
      ...new Set(ms.filter((x) => x.kind === 'visit').map((x) => `${x.title} [${x.detail ?? ''}]`))
    ].slice(0, cap.sites);
    if (sites.length) parts.push(`pages: ${sites.join('; ')}`);
    const byProject = new Map<string, Set<string>>();
    for (const f of ms.filter((x) => x.kind === 'file')) {
      const project = projectOf(f.detail ?? '');
      byProject.set(project, (byProject.get(project) ?? new Set()).add(f.title));
    }
    for (const [project, names] of [...byProject].slice(0, cap.projects))
      parts.push(`files changed in ${project}: ${[...names].slice(0, cap.files).join(', ')}`);
    const events = gate.calendar ? ms.filter((x) => x.kind === 'event') : [];
    const own = events.filter((x) => x.from_me).map((x) => x.title);
    const invites = events.filter((x) => !x.from_me).map((x) => x.title);
    if (own.length) parts.push(`calendar: ${own.join(', ')}`);
    if (parts.length || invites.length)
      hours.push({
        hour: h,
        text: `${String(h).padStart(2, '0')}:00${parts.length ? ` ${parts.join(' | ')}` : ''}`,
        invites,
        theirs
      });
  }
  const label = startOfDay(d.day).toDateString();
  return {
    heading: hours.length
      ? `Their day, ${label} (as Uuli noted it on their ${here.computer}):`
      : `Their day, ${label}: Uuli noted nothing (collection was off or paused).`,
    hours,
    summary: summaryOf(kept),
    moments: kept.length,
    events: kept.filter((m) => m.kind === 'event').length
  };
}

/** A window title in front, and whether someone else wrote it (a mail subject, a chat). */
interface WindowTitle {
  text: string;
  theirs: boolean;
}

/**
 * Window titles joined with " · " up to `max` characters. Someone else's go as slots, their words
 * added to `theirs` in order; a slot is never cut, so one that does not fit is left out.
 */
function windowsSaid(windows: WindowTitle[], max: number, theirs: TheirWords[]): string {
  const out: string[] = [];
  let used = 0;
  for (const w of windows) {
    const room = max - used - (out.length ? 3 : 0);
    if (room <= 0) break;
    if (w.theirs && w.text.length > room) continue;
    out.push(w.theirs ? SLOT : w.text.slice(0, room));
    if (w.theirs) theirs.push({ who: null, words: w.text, quoted: false });
    used += (out.length > 1 ? 3 : 0) + Math.min(w.text.length, room);
  }
  return out.join(' · ');
}

/**
 * The whole day in one line, from moments already through the gate: when it started and ended,
 * where the time went, AI sessions, how many messages with how many people, pages and projects.
 * Counts and app names only, so it says nothing the hours do not.
 */
function summaryOf(ms: Moment[]): string | null {
  const real = ms.filter((m) => !(m.kind === 'focus' && isAway(m.app)));
  if (!real.length) return null;
  const parts = [`From ${clockOf(real[0].at)} to ${clockOf(real.at(-1)!.at)}`];
  const time = new Map<string, number>();
  for (const f of real.filter((m) => m.kind === 'focus'))
    time.set(f.app ?? '', (time.get(f.app ?? '') ?? 0) + (f.minutes ?? 0));
  const top = [...time].sort((a, b) => b[1] - a[1]).filter(([, m]) => m >= 1);
  if (top.length)
    parts.push(
      `most time in ${top
        .slice(0, 6)
        .map(([app, m]) => `${app} ${minutesSaid(m)}`)
        .join(', ')}`
    );
  const agents = [
    ...new Set(real.filter((x) => x.kind === 'agent').map((x) => x.detail ?? x.title))
  ];
  if (agents.length) parts.push(`AI coding sessions in ${agents.slice(0, 6).join(', ')}`);
  const msgs = real.filter((x) => x.kind === 'message' || x.kind === 'alert');
  if (msgs.length) {
    const convs = new Set(msgs.map((m) => `${m.app}|${m.conversation}`)).size;
    const sent = msgs.filter((m) => m.from_me).length;
    parts.push(
      `${msgs.length} message${msgs.length > 1 ? 's' : ''} in ${convs} conversation${convs > 1 ? 's' : ''} (${sent} sent by them)`
    );
  }
  const pages = new Set(real.filter((x) => x.kind === 'visit').map((x) => x.title)).size;
  if (pages) parts.push(`${pages} page${pages > 1 ? 's' : ''} visited`);
  const projects = new Set(
    real.filter((x) => x.kind === 'file').map((f) => projectOf(f.detail ?? ''))
  );
  if (projects.size) parts.push(`files changed in ${[...projects].slice(0, 5).join(', ')}`);
  return `${parts.join('; ')}.`;
}

/** A day block as one text: its heading, then a bullet before each hour's line. */
export const dayText = (block: Pick<DayBlock, 'heading' | 'hours'>): string =>
  [block.heading, ...block.hours.map((h) => `- ${h.text}`)].join('\n');
