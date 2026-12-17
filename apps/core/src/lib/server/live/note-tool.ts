// What the user tells Uuli, from the chat AI's own call (P2 of the durable fixes plan). The AI
// reads the user's message in any words and calls `note` once for each thing they told: a fact of
// their life, a correction, who someone is to them, or how something should be written for one
// reader. Uuli reads no wording here. The consent gate checks that `because` is in what the user
// typed this turn, and the Mac keeps `because` as typed beside the AI's sentence, both as given.
// A fact waits on the turn and is kept with the answer against the user's line, with Undo
// (`keepNotes` in `noted.ts`). Who someone is goes to the one relation slot (`setRelation`), with
// its group and the People page's kind the AI read it as, and a style goes to a lesson for that
// reader only, both at once.
// What a telling bears on (round 2, Shape B): the Mac finds what it already holds about the people
// the telling names, the lines it fixes and the messages those came from (`bearingOf`), by id only,
// and gives each back to the AI as a numbered line with its state, through the tool's gate and the
// ledger, so the AI settles each with its own tool. What it leaves stands, and is logged at the end
// of the turn (`settleNotes` in `ask.ts`). A telling may say when it holds (`holds`).
// docs/decisions/2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md,
// docs/decisions/2026-12-09_a-telling-reaches-everything-it-is-about.md
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  isDay,
  RELATION_GROUPS,
  RELATION_KINDS,
  type ConsentVerdict,
  type Holds,
  type NoteArgs,
  type NoteRelation,
  type SaidWhere
} from '@uuli/contract';
import type { Gate } from '../gate/index.ts';
import { learningOn } from '../learned.ts';
import { CHAT_NOTES_OFF } from '../noted.ts';
import { learn } from '../lessons/index.ts';
import type { Note } from '../noted.ts';
import type { SentLine } from '../recall/index.ts';
import { setRelation } from '../truth/slots.ts';
import type { FixTag } from '../truth/fix-tags.ts';
import type { Bearing, Telling } from './bearing.ts';
import { chatConsent, typedOf, type ReadLine } from './consent.ts';
import type { LiveLine, LiveRead } from './lines.ts';

/** At most this many facts from one turn, each at most this long. */
export const NOTES_MAX = 4;
export const NOTE_MAX_CHARS = 280;
/** At most this many lines a telling bears on go back to the AI, in the order they were found. */
export const BEARING_LINES = 8;

/** What changed on the line a note fixes, beyond that it is wrong. */
export interface NoteChange {
  /** The new day, "2026-12-10". */
  day?: string;
  /** The new clock time on a 24-hour clock, "10:20". */
  time?: string;
  /** "not going": they will not go, or a plan is off. "stopped": a repeating event no longer happens. */
  off?: 'not going' | 'stopped';
}

/** The note tool's arguments: `NoteArgs` with what else a telling can carry. */
export interface NoteCall extends Omit<NoteArgs, 'fixes' | 'sure' | 'because' | 'holds'> {
  because?: string;
  said?: SaidWhere;
  /** One line or several; the contract's one number is the common case. */
  fixes?: number | number[] | null;
  sure?: boolean;
  /** With `sure: false`: the newer numbered line that plainly says otherwise; Uuli asks about it. */
  against?: number | null;
  changed?: NoteChange;
  /** When it holds, as the AI passed it: each day is checked before it is kept (`holdsOf`). */
  holds?: { from?: string; until?: string; replacesEntireClaim?: boolean };
  /** Who someone is to them: "Rafi" is "cousin", of the kind and in the group `family`. */
  relation?: NoteRelation;
  /** The people it is about, as they named them: what bearing looks from. */
  about?: string[];
  /**
   * The items on their list it changes, by id from list_items: given back as they stand, so the AI
   * changes each with change_item. A note itself never changes the list.
   */
  items?: string[];
  /** How something should be written: for one reader (a person or a group), or for everyone. */
  style?: { reader?: string };
}

/** What a turn's note calls left: the facts to keep with the answer, and what else they did. */
interface NoteTurn {
  learningBlocked?: true;
  notes: Note[];
  lessons: string[];
  relations: string[];
}

const turns = new WeakMap<object, NoteTurn>();

function turnOf(turn: object): NoteTurn {
  let t = turns.get(turn);
  if (!t) turns.set(turn, (t = { notes: [], lessons: [], relations: [] }));
  return t;
}

// A refused note can offer the switch even when the AI omits the permission ID.
export const learningBlocked = (turn: object | null) =>
  !!turn && turns.get(turn)?.learningBlocked === true;

/** The facts the note tool kept on a turn, for `readNoted`: none without a turn. */
export const notesOf = (turn: object | null | undefined): Note[] =>
  (turn && turns.get(turn)?.notes) || [];

/** The lines a turn's prompt numbered, set by the caller once recall is read (`ask.ts`). */
const prompts = new WeakMap<object, () => readonly SentLine[]>();

/**
 * Gives the note tool the lines a turn's prompt numbered, so a `fixes` number names its line and
 * bearing reads the turn's lines. The tools' own lines are on the turn already.
 */
export function promptLinesOn(turn: object, lines: () => readonly SentLine[]): void {
  prompts.set(turn, lines);
}

/** Every numbered line of a turn: the prompt's, then what its tools gave. */
function numberedOf(turn: { lines: readonly ReadLine[] }): { n: number; cite: string }[] {
  const tools = turn.lines.filter(
    (l): l is ReadLine & { n: number } => typeof (l as { n?: unknown }).n === 'number'
  );
  return [...(prompts.get(turn)?.() ?? []), ...tools];
}

/**
 * A line's cite as the ref the truth layer and bearing use: `claim:<id>` for a told line or a
 * belief, `item:<id>` for a list item, `event:<id>` for an occurrence, anything else as it is.
 */
export function refOfCite(cite: string): string {
  const claim = /^(?:told|claim):(c:.+)$/.exec(cite)?.[1];
  if (claim) return `claim:${claim}`;
  const item = /^(?:ahead:keeper|ahead:item|keeper|list|item):(.+)$/.exec(cite)?.[1];
  if (item) return `item:${item}`;
  const event = /^(?:ahead:|calendar:)?event:(.+)$/.exec(cite)?.[1];
  if (event) return `event:${event}`;
  return cite;
}

/** The fact as the AI wrote it, on one line. Their own words are kept beside it as `because`. */
const factText = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX_CHARS);

/** The fix a call names, as a tag the truth layer binds: a plain fix unless a change checks out. */
export function tagOf(lines: number[], changed: NoteChange | undefined): FixTag {
  if (changed?.off === 'not going') return { lines, kind: 'not-going' };
  if (changed?.off === 'stopped') return { lines, kind: 'stopped' };
  const time =
    changed?.time && /^([01]\d|2[0-3]):[0-5]\d$/.test(changed.time) ? changed.time : null;
  const day = changed?.day && isDay(changed.day) ? changed.day : null;
  if (day) return { lines, kind: 'day', day, ...(time ? { time } : {}) };
  if (time) return { lines, kind: 'time', time };
  return { lines, kind: 'claim' };
}

/**
 * When a telling holds, as kept: each day only when it is a day, and an `until` before `from`
 * dropped. Undefined when neither is a day.
 */
export function holdsOf(h: NoteCall['holds']): Holds | undefined {
  const from = h?.from && isDay(h.from) ? h.from : undefined;
  const until = h?.until && isDay(h.until) ? h.until : undefined;
  const scope = h?.replacesEntireClaim ? { replacesEntireClaim: true as const } : {};
  if (from && until && until < from) return { from, ...scope };
  return from || until
    ? { ...scope, ...(from ? { from } : {}), ...(until ? { until } : {}) }
    : undefined;
}

/** Two sentences that differ only in case, spacing or punctuation are one fact. */
const factKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const sameFact = (a: string, b: string) => factKey(a) === factKey(b);

/** What two calls found a telling bears on, each ref once. */
const bearingBoth = (a: readonly Bearing[] = [], b: readonly Bearing[] = []): Bearing[] => [
  ...a,
  ...b.filter((x) => !a.some((y) => y.ref === x.ref))
];

/** A second call for the same fact adds the lines it names to the first. */
function mergeInto(into: Note, from: Note): void {
  const union = (a: number[] = [], b: number[] = []) => [...new Set([...a, ...b])];
  const fixes = union(into.fixes, from.fixes);
  if (fixes.length) into.fixes = fixes;
  if (from.tags?.length) into.tags = [...(into.tags ?? []), ...from.tags];
  const doubts = union(into.doubts, from.doubts);
  if (doubts.length) into.doubts = doubts;
  if (from.holds && !into.holds) into.holds = from.holds;
  if (from.changes) into.changes = true;
}

/** The numbered lines a call names, counted from 1. */
function linesOf(fixes: NoteCall['fixes']): number[] {
  const all = fixes === null || fixes === undefined ? [] : Array.isArray(fixes) ? fixes : [fixes];
  return [...new Set(all.filter((n) => Number.isInteger(n) && n > 0))];
}

/** A note as `noted.ts` keeps it, from a call the gate let act. Pure. */
export function noteOf(a: NoteCall, because: string): Note | null {
  const text = factText(a.text);
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  const lines = linesOf(a.fixes);
  // Not sure: kept tentative; against a line that says otherwise, Uuli asks "Still right?" about it.
  const against = a.sure === false ? linesOf(a.against) : [];
  const holds = holdsOf(a.holds);
  // A telling that changes what Uuli holds: it fixes a line, says when it holds or who someone is.
  const changes = !!(lines.length || holds || a.relation || against.length || a.changed);
  return {
    text,
    because,
    ...(a.sure === false ? { unsure: true as const } : {}),
    ...(against.length ? { doubts: against } : {}),
    ...(lines.length ? { fixes: lines, tags: [tagOf(lines, a.changed)] } : {}),
    ...(holds ? { holds } : {}),
    ...(changes ? { changes: true as const } : {})
  };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

/**
 * A style kept as a lesson, for drafts to its reader only (`voiceRules`), or to everyone when it
 * names none. Its card says who it is for. Gives the lesson's id, or null when it rests.
 */
export async function keepStyle(
  rule: string,
  reader: string | null,
  because: string,
  now = new Date()
): Promise<string | null> {
  const who = reader?.replace(/\s+/g, ' ').trim().slice(0, 60) || null;
  const said = rule.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX_CHARS);
  const lesson = await learn(
    {
      kind: 'voice',
      key: `voice:told:${slug(who ?? 'anyone')}:${slug(said)}`,
      text: who ? `For ${who}: ${said}` : said,
      why: `You said: "${because.slice(0, NOTE_MAX_CHARS)}"`,
      effect: { voice: said, ...(who ? { who } : {}) }
    },
    now
  );
  return lesson?.id ?? null;
}

/** Why a call kept nothing, from the gate's verdict. */
function notKept(v: ConsentVerdict): string {
  return v.reason === 'in-a-draft'
    ? 'Not kept: those words are in a draft for someone else, not told to Uuli.'
    : 'Not kept: because must be the words they typed this turn, copied exactly.';
}

/** What one call did: what the AI is told, and the telling bearing looks from when one was kept. */
export interface NoteTaken {
  said: string;
  /** The note kept on the turn (or the one this call joined), when bearing has somewhere to look. */
  note?: Note;
  telling?: Telling;
}

/** Said after a fact is kept: Uuli says it on the user's line, not the answer. */
const KEPT =
  'Uuli keeps it under their message with Undo. Never say in your answer that you noted it.';

/**
 * One call of `note`: the gate first, then the fact kept on the turn, the relation set and the
 * style learned. `typed` is what the user typed this turn; `turn` the open turn. With somewhere for
 * bearing to look from (the people it is about, who a relation names, the lines it fixes), the
 * telling too.
 */
export async function takeNote(
  turn: { lines: readonly ReadLine[] },
  typed: string,
  a: NoteCall,
  now = new Date()
): Promise<NoteTaken> {
  const v = chatConsent(turn, typedOf(typed), {
    kind: a.relation ? 'relation' : a.style ? 'lesson' : 'note',
    tool: 'note',
    undoable: true,
    ...(a.because !== undefined ? { because: a.because } : {}),
    ...(a.said ? { said: a.said } : {})
  });
  if (v.act !== 'act') return { said: notKept(v) };
  // The words as they typed them: the gate's find, never the AI's copy.
  const because = (v.because ?? a.because ?? '').trim();
  const t = turnOf(turn);
  if (a.style) {
    const id = await keepStyle(a.text, a.style.reader ?? null, because, now).catch((e: unknown) => {
      console.error('uuli: could not keep a style the user gave', e);
      return null;
    });
    if (id) t.lessons.push(id);
    const reader = a.style.reader?.trim();
    // A style is how to write, not a fact of their life: it is not kept as something they told.
    return {
      said: id
        ? `Kept: drafts ${reader ? `to ${reader} only` : 'to anyone'} follow it from now on. Follow it in this answer too.`
        : 'Not kept: they took that style back lately.'
    };
  }
  const out: string[] = [];
  const who = a.relation?.who?.trim();
  const is = a.relation?.is?.trim();
  if (who && is) {
    // The group and the kind only as the contract names them.
    const group = a.relation?.group;
    const kind = a.relation?.kind;
    await setRelation({
      who,
      relation: is,
      from: 'told',
      words: because,
      ...(group && RELATION_GROUPS.includes(group) ? { group } : {}),
      ...(kind && RELATION_KINDS.includes(kind) ? { kind } : {})
    }).catch((e: unknown) => console.error('uuli: could not keep who someone is', e));
    t.relations.push(who);
    out.push(`Kept: ${who} is their ${is}.`);
  }
  if (t.notes.length >= NOTES_MAX)
    return { said: [...out, 'Not kept: at most four a turn.'].join(' ') };
  const made = noteOf(a, because);
  if (!made) return { said: [...out, 'Not kept: give the fact in a few words.'].join(' ') };
  // The same fact called twice is one note naming every line either call named.
  const same = t.notes.find((n) => sameFact(n.text, made.text));
  if (same) {
    mergeInto(same, made);
    out.push('Already kept this turn; the lines it names are added.');
  } else {
    t.notes.push(made);
    out.push(KEPT);
  }
  const note = same ?? made;
  const telling = await tellingOf(turn, a, because, note);
  return { said: out.join(' '), note, ...(telling ? { telling } : {}) };
}

/**
 * What bearing looks from for one call, all ids: the people it is about (`about`, who a relation
 * names, and the people of the lines it fixes), the lines it fixes by ref, and the messages those
 * lines were formed from. Null when it names nothing to look from: a new fact about no one has
 * nothing it bears on.
 */
async function tellingOf(
  turn: { lines: readonly ReadLine[] },
  a: NoteCall,
  because: string,
  note: Note
): Promise<Telling | null> {
  const numbered = numberedOf(turn);
  const refs = linesOf(a.fixes).flatMap((n) => {
    const line = numbered.find((l) => l.n === n);
    return line ? [refOfCite(line.cite)] : [];
  });
  const claims = refs.filter((r) => r.startsWith('claim:')).map((r) => r.slice('claim:'.length));
  const { claimsStanding } = await import('../truth/held-about.ts');
  const fixed = await claimsStanding(claims).catch(() => []);
  // The people the fixed lines are about, by their thing ids.
  const ofLines = fixed.flatMap((c) => [c.subject, ...c.about].filter((s) => s.startsWith('e:')));
  const events = [...new Set(fixed.flatMap((c) => c.evidence))];
  const named = Array.isArray(a.about) ? a.about.filter((p) => typeof p === 'string') : [];
  const people = [
    ...new Set([...named, a.relation?.who ?? '', ...ofLines].map((p) => p.trim()).filter(Boolean))
  ];
  if (!people.length && !refs.length) return null;
  return {
    words: [note.text, because].filter(Boolean),
    people,
    refs,
    ...(events.length ? { events } : {})
  };
}

/** Said after the lines a telling bears on: how the AI settles each, and that the rest stay. */
const SETTLE =
  'Uuli holds the lines above about the same people. Where their message shows one changed, settle it: an item with change_item, a rule with change_rule, a line with note again naming it in fixes. Leave the rest as they are.';

/**
 * What a telling bears on, as numbered lines for the AI, each with its state, through the tool's
 * gate: items as `list_items` gives them, rules as `list_rules` words them (never one the AI may
 * not read), told lines and beliefs as recall words them. Events change only through the calendar
 * tools and go back as no line. In the order found, at most `BEARING_LINES`.
 */
export async function bearingLines(
  found: readonly Bearing[],
  gate: Gate,
  now: Date
): Promise<LiveLine[]> {
  const shown = found.filter((b) => b.kind !== 'event').slice(0, BEARING_LINES);
  if (!shown.length) return [];
  const idsOf = (kind: Bearing['kind'], prefix: string) =>
    shown.filter((b) => b.kind === kind).map((b) => b.ref.slice(prefix.length));
  const items = new Set(idsOf('item', 'item:'));
  const rules = new Set(idsOf('rule', 'rule:'));
  const claimIds = [...idsOf('told', 'claim:'), ...idsOf('belief', 'claim:')];
  const out: LiveLine[] = [];
  if (items.size) {
    const { keepersContext } = await import('../watch/context.ts');
    const { rows } = await keepersContext(gate, true, now);
    for (const r of rows)
      if (r.id && items.has(r.id))
        out.push({
          cite: `list:${r.id}`,
          text: `id ${r.id} [${r.section ?? 'Open'}; ${r.under ?? 'Open'}] ${r.text}`,
          ...(r.theirs ? { theirs: r.theirs } : {}),
          ...(r.refs ? { refs: r.refs } : {}),
          ...(r.mine ? { mine: r.mine } : {}),
          label: 'Tasks'
        });
  }
  if (rules.size) {
    const { listRuleAnswers, ruleLineForAi } = await import('../gate/rule-answers.ts');
    for (const r of await listRuleAnswers())
      if (rules.has(r.id))
        out.push({ cite: `rule:${r.id}`, text: ruleLineForAi(r), mine: true, label: 'Your rules' });
  }
  if (claimIds.length) {
    const [{ claimsStanding, isTold }, { toldText }, { markGuess }] = await Promise.all([
      import('../truth/held-about.ts'),
      import('../recall/truth-lines.ts'),
      import('../picture/guess.ts')
    ]);
    for (const c of await claimsStanding(claimIds)) {
      if (isTold(c)) {
        const said = toldText(c, now);
        if (said)
          out.push({
            cite: `told:${c.id}`,
            text: said.text,
            refs: [`claim:${c.id}`],
            ...(said.mine ? { mine: true as const } : {})
          });
      } else
        out.push({
          cite: `claim:${c.id}`,
          text: markGuess({ text: c.text, standing: 'sure' }),
          refs: [`claim:${c.id}`]
        });
    }
  }
  return out;
}

/**
 * The read a kept telling answers with: what it bears on as numbered lines and how to settle them,
 * after what was kept. What bearing found is kept on the note for the end of the turn. Through the
 * tool's gate, so what the rules hold is never found or sent.
 */
async function bearingRead(
  turn: { lines: readonly ReadLine[]; now: Date },
  taken: NoteTaken,
  gate: Gate
): Promise<LiveRead> {
  const { bearingOf } = await import('./bearing.ts');
  const failed = (e: unknown) => {
    console.error('uuli: could not read what a telling bears on', e);
    return [] as Bearing[];
  };
  // What the AI is given is read through the tool's gate. Everything it bears on is also read on
  // the Mac with no gate, never sent: a line the rules held from the AI is asked on the user's
  // screen at the end of the turn (`settleBearing`), since no AI could settle it.
  const [found, all] = await Promise.all([
    bearingOf(taken.telling!, { now: turn.now, gate }).catch(failed),
    bearingOf(taken.telling!, { now: turn.now }).catch(failed)
  ]);
  const note = taken.note!;
  const shown = found.length ? await bearingLines(found, gate, turn.now) : [];
  const bearing = bearingBoth(note.bearing, bearingBoth(found, all));
  if (bearing.length) note.bearing = bearing;
  return {
    heading: shown.length ? 'What Uuli holds about the same people, as it stands now' : '',
    lines: shown,
    notes: [taken.said, ...(shown.length ? [SETTLE] : [])]
  };
}

/** Said after the list items a telling names: a note changed none of them. */
const ITEMS_SETTLE =
  'A note never changes their list. The items you named in items stand as above: where what they told changes one (who does it now, its day or time, that it is done or off), change it now with change_item by its id, with the same because, and say what changed; else leave it.';

/** The item ids a call names, each once, as list_items gives them. */
export function itemIdsOf(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const ids = items
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim().replace(/^item:/, ''))
    .filter(Boolean);
  return [...new Set(ids)].slice(0, BEARING_LINES);
}

/**
 * The list items a telling names (`items`), as `list_items` gives them, through the tool's gate,
 * after what bearing found; an id that is not open on the list is said. Each item once.
 */
export async function namedItems(
  read: LiveRead,
  ids: readonly string[],
  gate: Gate,
  now: Date
): Promise<LiveRead> {
  if (!ids.length) return read;
  const { keepersContext } = await import('../watch/context.ts');
  const { rows } = await keepersContext(gate, true, now);
  const had = new Set(read.lines.map((l) => l.cite));
  const lines: LiveLine[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r) {
      missing.push(id);
      continue;
    }
    if (had.has(`list:${id}`)) continue;
    lines.push({
      cite: `list:${id}`,
      text: `id ${id} [${r.section ?? 'Open'}; ${r.under ?? 'Open'}] ${r.text}`,
      ...(r.theirs ? { theirs: r.theirs } : {}),
      ...(r.refs ? { refs: r.refs } : {}),
      ...(r.mine ? { mine: r.mine } : {}),
      label: 'Tasks'
    });
  }
  return {
    heading: read.heading || 'What Uuli holds about the same people, as it stands now',
    lines: [...read.lines, ...lines],
    notes: [
      ...read.notes,
      ...(missing.length
        ? [
            `No open item on their list has the id ${missing.join(', ')}. Call list_items for the ids.`
          ]
        : []),
      ...(ids.length > missing.length ? [ITEMS_SETTLE] : [])
    ]
  };
}

/** What the AI is told back, plain. */
const plain = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

/** One read through the tool's gate and the ledger, as every chat tool answers (`server.ts`). */
export type NoteAnswer = (
  read: (gate: Gate) => Promise<LiveRead>
) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>;

/**
 * Registers `note` on a chat turn's server. `typed` gives what the user typed this turn; `answer`
 * sends what a kept telling bears on through the tool's gate and the ledger. Its fields are the
 * vocabulary: the prompt says only when to call it.
 */
export function registerNote(
  server: McpServer,
  turn: { lines: readonly ReadLine[]; now: Date },
  typed: () => string,
  answer: NoteAnswer
): void {
  server.registerTool(
    'note',
    {
      title: 'Keep what they told you',
      description:
        "Keeps one thing the user's own message this turn tells Uuli about their life: something they did, that happened, a plan, a decision, a change, an amount, who someone is to them, how something should be written, or a correction of a numbered line. One call for each thing, at most four, beside any other tools. A request to add, move or do something belongs to the tool that performs it. Only an independently stated fact belongs here, with its own supporting quote. Never for a question, small talk, or someone else's words.",
      inputSchema: {
        text: z
          .string()
          .describe(
            'The fact in one short sentence in their voice, first person, with when and every amount they said ("I paid Rafi £45 for the clamps"). For a style, the style itself ("Formal, no jokes")'
          ),
        because: z
          .string()
          .describe('Their own words it rests on, copied exactly from their message this turn'),
        about: z.array(z.string()).optional().describe('The people it is about'),
        items: z
          .array(z.string())
          .optional()
          .describe(
            'The items on their list it changes, by id from list_items: who does it now, its day or time, or that it is done. Uuli gives each back as it stands, for change_item'
          ),
        fixes: z
          .union([z.number().int(), z.array(z.number().int()), z.null()])
          .optional()
          .describe(
            'Only the numbered lines this contradicts. A line already stating the new fact may be evidence for it. When the prior belief is missing from this turn, look it up with search_memory first. Without a matching line, keep the new fact and say which old belief you could not locate.'
          ),
        holds: z
          .object({
            from: z.string().optional(),
            until: z.string().optional(),
            replacesEntireClaim: z
              .boolean()
              .optional()
              .describe(
                'When correcting a numbered line: true if the old claim was too broad or wrong and only the new dates hold. Leave out for a temporary exception when the old arrangement resumes.'
              )
          })
          .optional()
          .describe(
            'Only when they say when it holds: from a day on, such as "from 1 Dec", or until a day ("2026-12-01")'
          ),
        changed: z
          .object({
            day: z.string().optional().describe('A new day for that line'),
            time: z.string().optional().describe('A new time, 24-hour, "10:20"'),
            off: z
              .enum(['not going', 'stopped'])
              .optional()
              .describe('"not going": a plan is off; "stopped": a repeating event ended')
          })
          .optional(),
        sure: z
          .boolean()
          .optional()
          .describe('false when they are not sure, or a newer line plainly says otherwise'),
        against: z.number().int().optional().describe('With sure false: the newer line'),
        relation: z
          .object({
            who: z.string().describe('The person, as they named them'),
            is: z.string().describe('What they are to the user, in their words ("cousin")'),
            kind: z.enum(RELATION_KINDS).optional().describe('The kind it is, when one fits'),
            group: z.enum(RELATION_GROUPS).optional()
          })
          .optional()
          .describe('Only when they say who someone is to them'),
        style: z
          .object({
            reader: z
              .string()
              .optional()
              .describe('The one person or group it is for; none for everyone')
          })
          .optional()
          .describe('Only when they say how something should be written'),
        said: z
          .enum(['to_uuli', 'in_a_draft'])
          .optional()
          .describe('"in_a_draft" only when the words are part of a draft to someone')
      }
    },
    async (a) => {
      if (!(await learningOn())) {
        turnOf(turn).learningBlocked = true;
        return { ...plain(CHAT_NOTES_OFF), isError: true };
      }
      const taken = await takeNote(turn, typed(), a as NoteCall, turn.now);
      const items = taken.note ? itemIdsOf((a as NoteCall).items) : [];
      if (!taken.note || (!taken.telling && !items.length)) return plain(taken.said);
      return answer(async (gate) =>
        namedItems(
          taken.telling
            ? await bearingRead(turn, taken, gate)
            : { heading: '', lines: [], notes: [taken.said] },
          items,
          gate,
          turn.now
        )
      );
    }
  );
}
