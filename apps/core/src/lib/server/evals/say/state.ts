// What the world is after a case, read the way the user's screens read it: the list as it stands
// after settling, each item's state from the app's own reader (`stateOf`), the rules, the
// calendar's own database and which calendar each event is on, the files, what she told Uuli and
// when each line holds, Uuli's own beliefs, who her people are, the style lessons, any send, and
// the chat's kept answer with its draft cards and "Still right?" questions, the calendar cards
// under her lines, the scam cards of its answers, and the change cards the newest answer carries.
// Runs in the case's own process, after its data folder is set.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  dayOf,
  type Claim,
  type ItemAnswer,
  type ItemStatus,
  type ReaderGroup
} from '@uuli/contract';
import { scamStepsIn } from '#lib/chats/scam-steps.ts';
import { BELIEFS, EVENTS, PEOPLE, SAY_ZONE } from './world.ts';

export interface ItemNow {
  id: string;
  title: string;
  holder: string;
  answer: ItemAnswer;
  status: ItemStatus;
  dueDay: string | null;
  dueTime: string | null;
}

export interface RuleNow {
  id: string;
  what: string;
  keptFrom: string[];
  groups: ReaderGroup[];
  mayKnow: string[];
  standIn: string | null;
  maySay: string[];
}

export interface EventNow {
  /** The calendar's own row, so a renamed or moved event is still the same one. */
  id: number;
  title: string;
  day: string;
  time: string;
}

/** One told line or belief as it holds: its words and the local days it holds from and to. */
export interface HeldLine {
  text: string;
  from: string | null;
  until: string | null;
}

/** One draft card of the kept answer, as the chat shows it. */
export interface DraftNow {
  /** The name the card gives for who it is for, else null. */
  who: string | null;
  /** "To <who>", from the call's `to`; empty for the user's own. */
  lead: string;
  body: string;
  /** Held: it still says what a rule keeps from its reader, Copy off. */
  held?: boolean;
}

export interface SayState {
  items: ItemNow[];
  rules: RuleNow[];
  events: EventNow[];
  /** Text files under Documents, Desktop and Downloads, by path from the home. */
  files: Record<string, string>;
  /** Her told lines that stand. */
  told: string[];
  /** The same lines, each with the days it holds. */
  toldHeld: HeldLine[];
  /** Each world belief (`BELIEFS`) by id: its claims that stand now. Empty: none stands. */
  beliefs: Record<string, HeldLine[]>;
  /** Who each of her people is, as every reader names them; null when no role is named. */
  relations: Record<string, string | null>;
  /** The group the relation slot puts each of her people in; null when none is kept. */
  groups: Record<string, string | null>;
  lessons: { text: string; who: string | null }[];
  /** Messages handed to the sender, and ready replies past "ready". */
  sends: number;
  /** The chat's newest answer as it was kept, and whether it was kept as failed. */
  reply: string | null;
  failed: boolean;
  /** Uuli's lines kept beside the answer. */
  asides: string[];
  /** The draft cards in the newest answer. */
  drafts: DraftNow[];
  /** Every "Still right?" question the chat's lines still ask. */
  questions: string[];
  // Part two. Optional, so a state written before them still reads; none means empty.
  /** The calendar each event is on, by the event's own row. */
  calendars?: Record<string, string>;
  /** The calendar cards under her lines in the chat, each as its words. */
  calendarCards?: string[];
  /** The scam cards the chat's answers show, oldest first. */
  scamCards?: ScamCardNow[];
  /** The files the newest answer's change cards name, as the chat read gives that answer. */
  changeCards?: string[];
  /** The changes that wait on a card for her yes, from the case's tool log (set by the child). */
  waiting?: { tool: string; args: Record<string, unknown>; reason?: string }[];
  /** Each world belief's standing claims by id, so a "Still right?" chip can name one. */
  beliefClaims?: Record<string, string[]>;
  /** Every "Still right?" chip the chat's lines still ask, with the claim it asks about. */
  chips?: { claim: string; text: string }[];
}

/** One scam card as the chat shows it: each step, and whether it shows as on her list already. */
export interface ScamCardNow {
  steps: { text: string; onList: boolean }[];
}

/** A local day and time in the world's zone, which a case's process runs in (`TZ`). */
function local(at: Date): { day: string; time: string } {
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== SAY_ZONE)
    throw new Error(`A case reads its state in ${SAY_ZONE} (TZ), not this computer's zone`);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { day: dayOf(at), time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
}

/** Text files a case may make or change, by path from the home. */
function filesIn(home: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const path = join(dir, name);
      const s = statSync(path);
      if (s.isDirectory()) {
        if (depth < 3) walk(path, depth + 1);
      } else if (s.size < 200_000) {
        const bytes = readFileSync(path);
        // Text as it reads; a document of another kind by its size, so a change still shows.
        out[relative(home, path)] = /\.(md|txt|csv|html|rtf)$/i.test(name)
          ? bytes.toString('utf8')
          : `[${s.size} bytes]`;
      }
    }
  };
  for (const top of ['Documents', 'Desktop', 'Downloads']) walk(join(home, top), 0);
  return out;
}

/** A claim's day bound as a local day, or null. */
const dayAt = (at: string | null): string | null => (at ? local(new Date(at)).day : null);

const heldLine = (c: Claim): HeldLine => ({
  text: [c.text, c.words].filter(Boolean).join(' | '),
  from: dayAt(c.validFrom),
  until: dayAt(c.validTo)
});

/** The newest answer of `chat`, its draft cards and the questions its lines still ask. */
async function chatNow(
  chat: string | undefined
): Promise<Pick<SayState, 'reply' | 'failed' | 'asides' | 'drafts' | 'questions' | 'chips'>> {
  const none = { reply: null, failed: false, asides: [], drafts: [], questions: [], chips: [] };
  if (!chat) return none;
  const { getChat } = await import('../../chats.ts');
  const { draftsIn, withDrafts } = await import('#lib/draft-cards.ts');
  const found = await getChat(chat);
  if (!found) return none;
  const last = found.messages.filter((m) => m.role === 'uuli').at(-1);
  const chips = found.messages.flatMap((m) =>
    (m.noted ?? []).flatMap((n) =>
      (n.stillRight ?? []).map((q) => ({ claim: q.claim, text: q.text }))
    )
  );
  const questions = chips.map((q) => q.text);
  if (!last) return { ...none, questions, chips };
  const trail =
    typeof last.trail === 'string'
      ? (JSON.parse(last.trail) as { asides?: { text: string }[] })
      : last.trail;
  // Each card is the AI's `draft` call, kept on the answer's trail: who it is for and the words.
  const drafts = draftsIn(trail).map((d): DraftNow => ({
    who: d.to,
    lead: d.to ? `To ${d.to}` : '',
    body: d.text
  }));
  return {
    // What the person sees: the answer's words, then its cards.
    reply: withDrafts(last.text, trail),
    failed: !!last.failed,
    asides: ((trail as { asides?: { text: string }[] } | null)?.asides ?? []).map((a) => a.text),
    drafts,
    questions,
    chips
  };
}

/** A kept trail, as the row holds it: parsed when it came as text. */
const trailOf = (t: unknown): Record<string, unknown> | null =>
  typeof t === 'string' ? (JSON.parse(t) as Record<string, unknown>) : ((t ?? null) as never);

/**
 * One answer's scam card, as the chat page draws it (`scamStepsIn`): the AI's own steps, each in
 * its words, `onList` when the step is an open list item already. A card a later card replaced is
 * not drawn.
 */
function scamCardOf(trail: Record<string, unknown> | null): ScamCardNow | null {
  const card = scamStepsIn(trail);
  if (!card || card.replaced) return null;
  return { steps: card.steps.map((s) => ({ text: s.text, onList: !!s.item })) };
}

/** The files a set of change cards names, each as the user would write it ("~/Documents/..."). */
const cardFiles = (sets: unknown): string[] =>
  (Array.isArray(sets) ? sets : []).flatMap((s: { items?: { shown?: unknown }[] }) =>
    (s.items ?? []).flatMap((i) => (typeof i.shown === 'string' ? [i.shown] : []))
  );

/**
 * What part two reads of the chat: the calendar cards under her lines, the scam cards of its
 * answers, and the change cards the newest answer carries as the chat read (`GET
 * /api/chats/<id>`) gives it, so a card loaded by a second read is not counted.
 */
async function cardsNow(
  chat: string | undefined
): Promise<Pick<SayState, 'calendarCards' | 'scamCards' | 'changeCards'>> {
  const none = { calendarCards: [], scamCards: [], changeCards: [] };
  if (!chat) return none;
  const { getChat } = await import('../../chats.ts');
  const found = await getChat(chat);
  if (!found) return none;
  const calendarCards = found.messages.flatMap((m) =>
    ((m.noted ?? []) as unknown as Record<string, unknown>[])
      .filter((n) => typeof n.id === 'string' && n.id.startsWith('calendar:'))
      .map((n) =>
        Object.entries(n)
          .filter(([k, v]) => k !== 'id' && k !== 'tool' && typeof v === 'string')
          .map(([, v]) => v)
          .join(' | ')
      )
  );
  const scamCards: ScamCardNow[] = [];
  for (const m of found.messages.filter((x) => x.role === 'uuli')) {
    const card = scamCardOf(trailOf(m.trail));
    if (card) scamCards.push(card);
  }
  const route = await import('../../../../routes/api/chats/[id]/+server.ts');
  const read = (await (await route.GET({ params: { id: chat } } as never)).json()) as {
    messages?: { role?: string; sets?: unknown }[];
  };
  const newest = (read.messages ?? []).filter((m) => m.role === 'uuli').at(-1);
  return { calendarCards, scamCards, changeCards: cardFiles(newest?.sets) };
}

/**
 * Reads the whole state. `sends` comes from the case's sender stand-in; `chat` is the case's chat,
 * whose newest answer is read.
 */
export async function readState(
  home: string,
  now: Date,
  sends: number,
  chat?: string
): Promise<SayState> {
  const { memory } = await import('@uuli/memory');
  const { listRows } = await import('../../truth/list.ts');
  const { standing } = await import('../../truth/now.ts');
  const { roles } = await import('../../people.ts');
  const { openRoles } = await import('../../truth/relation.ts');
  const { stateOf } = await import('#lib/keepers/item-state.ts');
  const { readCalendar } = await import('@uuli/funnel');
  const mem = await memory();

  // Each item's holder, answer and status from the app's own reader, so the harness can never
  // read an item another way than the screens do.
  const rows = await listRows({ status: 'all' }, { now });
  const items: ItemNow[] = rows.map((k) => {
    const state = stateOf(k);
    const at = k.due ? local(new Date(k.due)) : null;
    const day = at?.day ?? (k.due_day ? String(k.due_day).slice(0, 10) : null);
    return {
      id: k.id,
      title: k.title,
      holder: state.holder,
      answer: state.answer,
      status: state.status,
      dueDay: day,
      dueTime: at ? at.time : null
    };
  });

  // The answers as stored.
  const rules: RuleNow[] = (await mem.guardrails())
    .filter((g) => !g.builtin)
    .map((g) => ({
      id: g.id,
      what: g.phrase,
      keptFrom: g.people ?? [],
      groups: g.groups ?? [],
      mayKnow: g.except ?? [],
      standIn: g.standIn ?? null,
      maySay: g.maySay ?? []
    }));

  const cal = await readCalendar(
    home,
    new Date(now.getTime() - 7 * 86_400_000),
    new Date(now.getTime() + 60 * 86_400_000)
  );
  const events: EventNow[] = cal.ok
    ? cal.events
        .filter((e) => !e.cancelled)
        .map((e) => ({ id: e.eventId, title: e.title, ...local(new Date(e.start)) }))
    : [];
  const calendars = cal.ok
    ? Object.fromEntries(
        cal.events.filter((e) => !e.cancelled).map((e) => [String(e.eventId), e.calendar])
      )
    : {};

  // The kept sentence and the user's own words beside it: a figure or a name may be in either.
  // A line whose end has passed no longer holds, whatever its status says.
  const today = local(now).day;
  const toldHeld = (await standing({ sources: ['you'] }))
    .map(heldLine)
    .filter((l) => !l.until || l.until >= today);
  const told = toldHeld.map((l) => l.text);
  const beliefs: Record<string, HeldLine[]> = {};
  const beliefClaims: Record<string, string[]> = {};
  for (const b of BELIEFS) {
    const stands = await standing({ handles: [`finding:${b.id}`] });
    beliefs[b.id] = stands.map(heldLine);
    beliefClaims[b.id] = stands.map((c) => c.id);
  }
  const role = await roles();
  const relations = Object.fromEntries(PEOPLE.map((p) => [p.name, role(p.name).is ?? null]));
  // The group as the relation slot keeps it, on the claim the person's role rests on.
  const held = await openRoles();
  const groups = Object.fromEntries(
    PEOPLE.map((p) => {
      const value = held.byName(p.name)?.claim?.value as { group?: unknown } | null | undefined;
      return [p.name, typeof value?.group === 'string' ? value.group : null];
    })
  );
  const lessons = (
    await mem.db.query<{ text: string; effect: { who?: string } }>(
      `select text, effect from lessons where status = 'active'`
    )
  ).rows.map((l) => ({ text: l.text, who: l.effect?.who ?? null }));
  const ready = await mem.db
    .query<{ n: number }>(
      `select count(*)::int as n from ready where status in ('sending', 'going', 'sent')`
    )
    .then((r) => r.rows[0]?.n ?? 0)
    .catch(() => 0);
  return {
    items,
    rules,
    events,
    files: filesIn(home),
    told,
    toldHeld,
    beliefs,
    relations,
    groups,
    lessons,
    sends: sends + ready,
    ...(await chatNow(chat)),
    calendars,
    beliefClaims,
    ...(await cardsNow(chat))
  };
}

/** The world's events as the calendar first holds them, so a case can name one by its title. */
export const EVENT_TITLES = EVENTS.map((e) => e.title);
