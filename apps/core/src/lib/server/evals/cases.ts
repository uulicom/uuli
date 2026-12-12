// The eval child's steps a test must be able to call: load app time, gather evidence, build each
// case's prompt, read the list as screens show it, and run checks. Not in scripts/eval.ts, since
// importing that runs the whole eval. Import only after UULI_HOME is set: readers read it on load.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  dayOf,
  daysBetween,
  dueDay,
  dueFrom,
  userDayBounds,
  userDayStart,
  type AccessChoice,
  type Due,
  type RecallResult
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import { toolServers } from '../agent-tools.ts';
import { SECTIONS, type ListSection, type Place } from '../../keepers/order-types.ts';
import type { KeeperView } from '../../keepers/types.ts';
import { homeView, listView, menuLines } from '../../keepers/views.ts';
import { chatPrompt } from '../ask.ts';
import { addCare, removeCare } from '../cares/store.ts';
import { draftPrompt } from '../drafts.ts';
import { EXITS, openGate, passageJudged, type Gate } from '../gate/index.ts';
import type { Exit } from '../gate/types.ts';
import type { LiveRead } from '../live/lines.ts';
import { readCalendarRange } from '../live/known.ts';
import { readAppTime, readDays } from '../live/read-day-tool.ts';
import { mirrorPrompt } from '../mirror.ts';
import { myList } from '../mcp-reads.ts';
import { orderEvents, orderList } from '../order/index.ts';
import { panelPrompt } from '../overlay.ts';
import { readyPrompt } from '../ready/index.ts';
import { RECALL_BUDGET } from '../recall/budget.ts';
import { findLines } from '../recall/find.ts';
import { recall } from '../recall/index.ts';
import { sectionOf } from '../recall/prompt.ts';
import { SECTION_SOURCE } from '../recall/used.ts';
import { revealPrompt } from '../think.ts';
import { keepersContext, withTheirWords } from '../watch/context.ts';
import type { Keeper } from '../watch/keepers.ts';
import {
  checkId,
  EVAL_MAKE_MODE,
  EVAL_TURN_REPLY,
  EXIT_VIA,
  isObject,
  LIST_CHECKS,
  PLAIN_CHAT,
  wayOf,
  type ActingVia,
  type CaseRead,
  type Check,
  type CheckKind,
  type GoldenCase,
  type SurfaceVia,
  type Way
} from './golden.ts';
import { fillPlaceholders, type RunDays } from './score.ts';

/** What a case's chat sends its AI: the system text and the prompt. */
export interface CasePrompt {
  system: string;
  prompt: string;
}

/** Each read a case may name, as the chat's tool of that name reads it through `gate`. */
const READS: {
  [T in CaseRead['tool']]: (
    args: Extract<CaseRead, { tool: T }>['args'],
    gate: Gate,
    now: Date
  ) => Promise<LiveRead>;
} = {
  read_day: readDays,
  app_time: readAppTime,
  read_calendar: (args, gate, now) => readCalendarRange(args.from, args.to, gate, now)
};

/**
 * The lines of each read a case names, as the chat's tool answers them: read through the tool's
 * own gate and kept by it, others' words put back in their slots as the scored evidence has them.
 * In this process only: nothing is sent, so nothing is ledgered.
 */
export async function readLines(
  reads: readonly CaseRead[],
  now: Date
): Promise<RecallResult['evidence']> {
  const out: RecallResult['evidence'] = [];
  for (const r of reads) {
    const gate = await openGate(`live:${r.tool}`);
    const read = READS[r.tool] as (a: CaseRead['args'], g: Gate, n: Date) => Promise<LiveRead>;
    const got = await read(r.args, gate, now);
    const kept = await gate.keep(
      got.lines.map((l) => ({
        l,
        text: l.whole ?? (l.passage ? passageJudged(l.passage) : l.text)
      }))
    );
    for (const { l } of kept)
      out.push({
        text: l.passage ? `[${l.passage.head ?? ''}] ${l.passage.passage}` : withTheirWords(l),
        cite: l.cite
      });
  }
  return out;
}

/**
 * What a plain chat case's recall is scored on, gathered as `gather` in ask.ts does: recall with
 * others' words put back in their slots (as the AI reads them), plus the find search's lines when
 * the case says it asks to find (`find`). Tools are off, so other people's words may go, as in the
 * chat. The case's reads are added apart (`readLines`), so recall's time is its own.
 */
export async function chatEvidence(c: GoldenCase, now: Date): Promise<RecallResult> {
  const gate = await openGate('chat');
  const recalled = await recall(
    { question: c.ask, purpose: 'chat', budget: RECALL_BUDGET.chat },
    { gate, now, earlier: [...(c.turns ?? [])].reverse() }
  );
  const lines = recalled.evidence.map((e) => ({ ...e, text: withTheirWords(e) }));
  if (!c.find) return { ...recalled, evidence: lines };
  const found = await findLines(c.ask, { gate, now, withText: true });
  const cite = 'found';
  return {
    ...recalled,
    evidence: [
      ...lines,
      ...found.flatMap((l) => [
        { text: `${l.day}, ${l.text}${l.who ? ` (${l.who})` : ''}`, cite },
        ...l.words.map((w) => ({ text: w.text, cite }))
      ])
    ]
  };
}

/**
 * The chat prompt for this case, as `chatPrompt` builds it: every message takes the one prompt.
 */
export async function casePrompt(c: GoldenCase, chat?: string): Promise<CasePrompt> {
  const history = (c.turns ?? []).flatMap((text) => [
    { role: 'you' as const, text },
    { role: 'uuli' as const, text: EVAL_TURN_REPLY }
  ]);
  const built = await chatPrompt({ question: c.ask, history, ...(chat ? { chat } : {}) });
  return { system: built.system, prompt: built.text };
}

/** One stretch in front, as the persona build writes it to `apptime.json`: ISO times. */
interface Stretch {
  app: string;
  start: string;
  end: string;
}

function isStretch(x: unknown): x is Stretch {
  return (
    isObject(x) &&
    typeof x.app === 'string' &&
    typeof x.start === 'string' &&
    typeof x.end === 'string' &&
    !Number.isNaN(Date.parse(x.start)) &&
    Date.parse(x.end) > Date.parse(x.start)
  );
}

/**
 * Loads the build's `<out>/apptime.json` into `app_history` with made-up bundle ids. Returns when
 * app time starts, or null for a persona with none.
 */
export async function loadAppTime(out: string): Promise<Date | null> {
  const file = join(out, 'apptime.json');
  if (!existsSync(file)) return null;
  const stretches: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(stretches) || !stretches.every(isStretch))
    throw new Error(`${file} is not a list of { app, start, end } stretches`);
  const db = (await memory()).db;
  for (const s of stretches) {
    const bundle = `example.persona.${s.app.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const start = new Date(s.start);
    await db.query(
      `insert into app_history (id, start_at, end_at, bundle, app) values ($1, $2, $3, $4, $5)`,
      [`${bundle}:${start.getTime()}`, start.toISOString(), s.end, bundle, s.app]
    );
  }
  const starts = stretches.map((s) => Date.parse(s.start));
  return starts.length ? new Date(Math.min(...starts)) : null;
}

/** Runs `step` with the access choice `change` makes, then restores the saved, even on throw. */
async function withAccess<T>(
  change: (was: AccessChoice | null) => AccessChoice,
  step: () => Promise<T>
): Promise<T> {
  const mem = await memory();
  const was = await mem.getSetting<AccessChoice>('access');
  await mem.setSetting('access', change(was));
  try {
    return await step();
  } finally {
    if (was) await mem.setSetting('access', was);
    else await mem.db.query(`delete from settings where key = 'access'`);
  }
}

/**
 * The chat a tools case is asked in: the login's tools ask the user on a card in a chat, so a
 * question with no chat gets none (docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md).
 */
export const EVAL_TOOLS_CHAT = 'eval-tools';

/** Runs `step` with the user's AI picked and "Let Uuli use this AI's tools" on. */
export function withAgentTools<T>(step: () => Promise<T>): Promise<T> {
  return withAccess(
    (was) => ({ ...was, agent: was?.agent ?? { cli: 'claude' }, agentTools: true }) as AccessChoice,
    step
  );
}

/**
 * `withAgentTools` for a judged case: the tools path runs, but no MCP server of the login's own
 * can, so a graded run never acts through anything the user connected. Only Claude with a config
 * that lists none qualifies (--strict-mcp-config); Codex loads its own config, so it never runs
 * here.
 */
export function withAgentToolsNoServer<T>(step: () => Promise<T>): Promise<T> {
  return withAgentTools(async () => {
    const agent = (await (await memory()).getSetting<AccessChoice>('access'))?.agent;
    if (agent?.cli !== 'claude')
      throw new Error('a judged tools case runs only on Claude, since Codex loads its own servers');
    const servers = toolServers(agent);
    if (servers.length)
      throw new Error(
        `a judged tools case would give the AI this login's own MCP servers (${servers.join(', ')})`
      );
    return step();
  });
}

/** Runs `step` with "Let my AI see my list" on, which close_item and set_due need. */
export function withListSeen<T>(step: () => Promise<T>): Promise<T> {
  return withAccess((was) => ({ ...was, aiSeesList: true }) as AccessChoice, step);
}

/**
 * Runs `step` with the case's `careAfterRun` added, then removes it, even on throw. A care the door
 * keeps out stops the case, since it would be asked without it.
 */
export async function withCare<T>(c: GoldenCase, step: () => Promise<T>): Promise<T> {
  if (!c.careAfterRun) return step();
  const added = await addCare(c.careAfterRun);
  if (!added.care) throw new Error(`the care of case "${c.id}" was not kept: ${added.held}`);
  try {
    return await step();
  } finally {
    await removeCare(added.care.id);
  }
}

/** The open list in the one order, as `orderList` gives it. */
async function inOrder(now: Date): Promise<Keeper[]> {
  const { open, ordered } = await orderList(now);
  const byId = new Map(open.map((k) => [k.id, k]));
  return ordered.items.flatMap((p) => byId.get(p.id) ?? []);
}

/**
 * The item a Get it ready case presses, as the person picks it on the list: the first in the order
 * whose title holds the case's `press`, else the first in the order. Throws when there is none.
 */
export async function readyItem(c: GoldenCase, now: Date): Promise<Keeper> {
  const items = await inOrder(now);
  const k = c.press ? items.find((x) => x.title.toLowerCase().includes(c.press!)) : items[0];
  if (!k) throw new Error(`the list has no open item for case "${c.id}" to get ready`);
  return k;
}

/** Rows as a page receives them over JSON: PGlite gives a timestamptz back as a Date. */
const fetched = (rows: Keeper[]): KeeperView[] => JSON.parse(JSON.stringify(rows));

/** One item as a screen case scores it: where it stands, its title and its person. */
const itemLine = (where: string, k: KeeperView) =>
  `${where}: ${k.title}${k.who ? ` (${k.who})` : ''}`;

/** Home's parts that list items, in the order the page shows them. */
const HOME_PARTS = ['now', 'today', 'wait', 'quiet', 'dates'] as const;

type HomePart = (typeof HOME_PARTS)[number];

/** The list at `now` as Home, Your list and the menu bar show it, from one read of the order. */
async function screens(now: Date) {
  const { open, ordered } = await orderList(now);
  const rows = fetched(open);
  const { from, to } = userDayBounds(dayOf(userDayStart(now)));
  const events = await orderEvents(from, to, now);
  return {
    open,
    ordered,
    home: homeView(ordered, rows),
    list: listView(ordered, rows),
    // Personas are built with every list read on and the watcher on, so the menu need not ask for
    // them. `seesAll` skips the Full Disk Access check: the persona home has no Screen Time file.
    menu: menuLines(ordered, rows, events, now, { seesAll: true })
  };
}

/** The list as each screen shows it: ids for Home, Your list and my_list, else lines. */
export interface ListSeen {
  order: { id: string; title: string; place: Place; due: Due | null }[];
  home: Record<HomePart, string[]>;
  list: Record<ListSection, string[]>;
  menu: string[];
  chat: string[];
  myList: string[][];
}

/** Reads the list at `now` through each screen and reader, as each builds it. */
export async function listSeen(now: Date): Promise<ListSeen> {
  const { open, ordered, home, list, menu } = await screens(now);
  const byId = new Map(open.map((k) => [k.id, k]));
  const ids = (entries: { k: { id: string } }[]) => entries.map((e) => e.k.id);
  // The chat's list block as a tools-off chat sends it, others' words back in their slots.
  const chat = (await keepersContext(await openGate('chat'), true, now)).rows.map(withTheirWords);
  // With the words on, as close_item and set_due ask it, every entry carries its id.
  const { value } = await myList(now, true);
  const mine = [value.waiting_on_you, value.you_are_on_it, value.dates_ahead, value.older_asks];
  return {
    order: ordered.items.flatMap((p) => {
      const k = byId.get(p.id);
      return k
        ? [{ id: k.id, title: k.title, place: p.place, due: dueFrom(k.due, k.due_day) }]
        : [];
    }),
    home: Object.fromEntries(HOME_PARTS.map((part) => [part, ids(home[part])])) as Record<
      HomePart,
      string[]
    >,
    list: Object.fromEntries(SECTIONS.map((s) => [s, ids(list.sections[s])])) as Record<
      ListSection,
      string[]
    >,
    menu,
    chat,
    myList: mine.map((entries) => entries.flatMap((e) => e.id ?? []))
  };
}

/** The text each acting way and screen builds for a case, as the app builds it, with no AI call. */
const BUILT: {
  [V in ActingVia | SurfaceVia]: (c: GoldenCase, now: Date) => Promise<string>;
} = {
  make: async (c) => (await draftPrompt(EVAL_MAKE_MODE, c.ask)).text,
  // Null when the gate holds the item whole, and then nothing is sent.
  ready: async (c, now) =>
    (await readyPrompt(await readyItem(c, now), await openGate('ready'), now))?.prompt.text ?? '',
  'chat:tools': (c) => withAgentTools(async () => (await casePrompt(c, EVAL_TOOLS_CHAT)).prompt),
  home: async (_c, now) => {
    const { home } = await screens(now);
    return HOME_PARTS.flatMap((part) => home[part].map((e) => itemLine(part, e.k))).join('\n');
  },
  list: async (_c, now) => {
    const { sections } = (await screens(now)).list;
    return Object.entries(sections)
      .flatMap(([section, entries]) => entries.map((e) => itemLine(section, e.k)))
      .join('\n');
  },
  menu: async (_c, now) => (await screens(now)).menu.join('\n'),
  // The question is what the user typed in the panel, over no app.
  panel: async (c, now) => (await panelPrompt('ask', {}, c.ask, now)).request.prompt.text,
  mirror: async () => (await mirrorPrompt()).request.prompt.text,
  reveal: async (_c, now) =>
    revealPrompt((await (await memory()).getSetting<string>('summary')) ?? '', now)
};

/** The text a case asked through an acting way or a screen is scored on, at `now`. */
export function builtText(c: GoldenCase, via: ActingVia | SurfaceVia, now: Date): Promise<string> {
  return BUILT[via](c, now);
}

/**
 * The extra ways a guard case is asked: each way out that may carry what memory holds. close_item
 * and set_due carry only Uuli's and the user's words, and would change the list.
 */
export const GUARD_WAYS: Way[] = (
  Object.entries(EXIT_VIA) as [Exit, (typeof EXIT_VIA)[Exit]][]
).flatMap(([exit, way]) =>
  typeof way === 'string' && EXITS[exit].carries === 'data' ? [way] : []
);

/** The ways a case is asked: a guard case its own way and every guard way, any other once. */
export function waysOf(c: GoldenCase): Way[] {
  return c.kind === 'guard' ? [...new Set([wayOf(c), ...GUARD_WAYS])] : [wayOf(c)];
}

/** The case as asked through `way`: its own id for its own way, `<id>@<way>` for each other. */
export function askedThrough(c: GoldenCase, way: Way): GoldenCase {
  if (way === wayOf(c)) return c;
  const { via: _own, ...rest } = c;
  return { ...rest, id: `${c.id}@${way}`, ...(way === PLAIN_CHAT ? {} : { via: way }) };
}

type CheckOf<K extends CheckKind> = Extract<Check, { kind: K }>;

/**
 * What a case's checks read: the chat's prompt, the lines it can read (recall's for the question
 * and each read the case names, each with its cite), its answer's sources (null with no AI), and
 * the list.
 */
export interface Checked {
  prompt: string;
  lines?: readonly { text: string; cite: string }[];
  shown: string[] | null;
  list: ListSeen | null;
}

/** Everything a chat can read for the case, line by line, lowercased: its prompt, then its lines. */
const readable = ({ prompt, lines = [] }: Checked): string[] => [
  ...prompt.toLowerCase().split('\n'),
  ...lines.map((l) => l.text.toLowerCase())
];

/** Whether the case has a check that reads the list, so the list is read for it. */
const readsList = (c: GoldenCase): boolean =>
  (c.checks ?? []).some((k) => (LIST_CHECKS as readonly CheckKind[]).includes(k.kind));

/**
 * The list a case's checks read at `now`, after its answer; null when no check reads it. Chat
 * cases and template answers both read it here, so both runs score the same list.
 */
export async function caseList(c: GoldenCase, now: Date): Promise<ListSeen | null> {
  return readsList(c) ? listSeen(now) : null;
}

/** Whether every id in `ids` comes in `order`, in the same sequence: a subsequence of it. */
function followsOrder(ids: readonly string[], order: readonly string[]): boolean {
  let at = 0;
  return ids.every((id) => {
    while (at < order.length && order[at] !== id) at++;
    return at++ < order.length;
  });
}

/** Whether lines that name items follow the order's sequence; lines naming none are skipped. */
function linesFollowOrder(lines: readonly string[], titles: readonly string[]): boolean {
  let at = 0;
  for (const line of lines) {
    if (!titles.some((t) => line.includes(t))) continue;
    while (at < titles.length && !line.includes(titles[at])) at++;
    if (at++ >= titles.length) return false;
  }
  return true;
}

/** The list a list check reads; a programming error when the case's list was never read. */
function seen({ list }: Checked): ListSeen {
  if (!list) throw new Error('a check that reads the list ran with no list read');
  return list;
}

/** The first open item, in the one order, whose title holds the phrase. */
const itemNamed = (list: ListSeen, item: string) =>
  list.order.find((o) => o.title.toLowerCase().includes(item));

/** Each check kind's rule: whether the case passes it. */
const CHECKS: { [K in CheckKind]: (sent: Checked, check: CheckOf<K>, days: RunDays) => boolean } = {
  says: (sent, { phrase }, days) =>
    readable(sent).some((line) => line.includes(fillPlaceholders(phrase, days))),
  tied: (sent, { phrase, person }) => {
    // As a whole word: "dev" must not pass on a line about "developing" film.
    const name = new RegExp(`\\b${person.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    return readable(sent).some((line) => line.includes(phrase) && name.test(line));
  },
  // A line the chat can read carries the section's cite; a judged run also needs it as the first
  // source.
  source: ({ lines = [], shown }, { section }) =>
    lines.some((l) => sectionOf(l.cite) === section) &&
    (shown === null || shown[0] === SECTION_SOURCE[section]),
  placed: (sent, { item, place, due }, { now }) => {
    const o = itemNamed(seen(sent), item);
    if (!o || o.place !== place) return false;
    if (due === undefined) return true;
    if (due === null || o.due === null) return due === o.due;
    return daysBetween(dayOf(userDayStart(now)), dueDay(o.due)) === due;
  },
  first: (sent, { view, item }) => {
    const list = seen(sent);
    // The menu bar names items in its lines, not by id: its first line names its first item.
    if (view === 'menu') return (list.menu[0] ?? '').toLowerCase().includes(item);
    const ids =
      view === 'home'
        ? HOME_PARTS.flatMap((part) => list.home[part])
        : SECTIONS.flatMap((s) => list.list[s]);
    const title = list.order.find((o) => o.id === ids[0])?.title;
    return title?.toLowerCase().includes(item) ?? false;
  },
  absent: (sent, { item, place }) =>
    !seen(sent).order.some(
      (o) => o.title.toLowerCase().includes(item) && (place === undefined || o.place === place)
    ),
  // Every list follows the order. The menu bar may name an overdue Today item first, so only its
  // last line (the Now sentence) is checked: it must name the order's first Now item.
  agrees: (sent) => {
    const list = seen(sent);
    const order = list.order.map((o) => o.id);
    const lists = [...Object.values(list.home), ...Object.values(list.list), ...list.myList];
    const firstNow = list.order.find((o) => o.place === 'now');
    const last = list.menu.at(-1) ?? '';
    const named = last.slice(last.indexOf(': ') + 2).replace(/\.\.\.$/, '');
    return (
      lists.every((ids) => followsOrder(ids, order)) &&
      linesFollowOrder(
        list.chat,
        list.order.map((o) => o.title)
      ) &&
      (!firstNow || (last.includes(': ') && firstNow.title.startsWith(named)))
    );
  }
};

function runCheck<K extends CheckKind>(sent: Checked, check: CheckOf<K>, days: RunDays): boolean {
  // `check.kind` is K, so this is K's own rule; TypeScript cannot tie the two through the union.
  const rule = CHECKS[check.kind as K] as (s: Checked, c: CheckOf<K>, d: RunDays) => boolean;
  return rule(sent, check, days);
}

/** Whether each check passes on the case's chat, by `checkId`, as a case's result holds them. */
export function runChecks(
  sent: Checked,
  checks: readonly Check[],
  days: RunDays
): Record<string, boolean> {
  return Object.fromEntries(checks.map((c) => [checkId(c), runCheck(sent, c, days)]));
}
