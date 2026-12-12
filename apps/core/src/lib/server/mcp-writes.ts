// What the connected AI may change on the list over MCP, with "Let my AI see my list" on: close an
// item, or set or clear its due date. Each change keeps the old fields (`ai_change`) for Undo
// under "Your AI changed". Nothing here sends, schedules or deletes.
// docs/decisions/2026-11-25_your-ai-reads-their-words-fenced-and-closes-with-undo.md
//
// `prepare` works out the change, the MCP server records it in the ledger, then `write` makes it,
// through the list's one writer (`applyChange`). A change whose ledger row cannot be written is
// never made.
import {
  dueStart,
  readDue,
  type AccessChoice,
  type ItemState,
  type SlotValues
} from '@uuli/contract';
import { apply, undo, type NewClaim } from './truth/apply.ts';
import { memory } from '@uuli/memory';
import { judge } from './core/door.ts';
import { closeLesson, learn, type Learned } from './lessons/index.ts';
import { readPicture } from './picture/index.ts';
import type { Effect } from './picture/types.ts';
import { listRow, listRows } from './truth/list.ts';
import { YOU } from './you.ts';
import { sayDay, type AiChange, type Keeper } from './watch/keepers.ts';
import { applyChange } from './watch/item-state.ts';

/** What a tool would do: the line its answer says, and the write to make once it is recorded. */
export interface Prepared {
  said: string;
  write?: () => Promise<void>;
}

/** The longest note from the AI kept on an item. */
const NOTE_MAX = 200;
/** How long a change stays under "Your AI changed" on Your list. */
export const AI_CHANGE_DAYS = 7;

export const LIST_OFF =
  'The user has not let their AI change their list. They can turn on "Let my AI see my list" in Uuli\'s Settings, under Your AI.';

/** Whether "Let my AI see my list" is on. */
export async function aiSeesList(): Promise<boolean> {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return !!access?.aiSeesList;
}

/** The open item with this id, as the truth layer holds it, or a line saying why there is none. */
async function openItem(id: string): Promise<Keeper | string> {
  const k = await listRow(id);
  if (!k) return `No item on the list has the id ${id}. Call my_list for the ids.`;
  if (k.status !== 'open' && k.status !== 'maybe-changed')
    return `Item ${id} is not open any more, so nothing changed.`;
  return k;
}

/** The AI's note as it may be kept: one line, cut short, through the door. Null if none or held. */
async function keptNote(note: string | undefined): Promise<string | undefined> {
  const t = note?.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
  if (!t) return undefined;
  const d = await judge(YOU, { note: t });
  return d.action === 'drop' ? undefined : t;
}

const before = (k: Keeper): AiChange['before'] => ({
  status: k.status,
  due: k.due ? new Date(k.due).toISOString() : null,
  due_day: k.due_day,
  ask_again: k.ask_again
});

/**
 * What the user's AI did to an item, as the user's word on its slot, through the truth layer's one
 * writer: the user connected it and sees it with Undo. Gives the change for Undo; null on failure,
 * when the list row's own change still stands.
 */
async function aiSays<S extends 'item.status' | 'item.due'>(
  id: string,
  slot: S,
  value: SlotValues[S],
  text: string,
  now: Date
): Promise<number | null> {
  return apply(
    'ai-list',
    [
      {
        op: 'add',
        claim: {
          subject: `item:${id}`,
          slot,
          value: value as NewClaim['value'],
          text,
          source: 'you',
          force: 'settles',
          bound: 'exact',
          receipts: [
            { source: 'your AI', detail: slot === 'item.status' ? 'close_item' : 'set_due' }
          ]
        }
      }
    ],
    { now }
  )
    .then((done) => done.change)
    .catch((e: unknown) => {
      console.error('uuli: could not keep what the AI changed as a claim', e);
      return null;
    });
}

/**
 * Writes what the AI changed through the list's one writer, after its word went to the truth
 * layer (`aiSays`) and its ledger row was written: the row, the history line, and the old fields
 * kept for "Your AI changed" with its Undo.
 */
async function aiWrites(
  id: string,
  after: Partial<ItemState>,
  change: AiChange,
  entry: string,
  now: Date
): Promise<void> {
  const field = after.status ? 'status' : 'due';
  await applyChange(
    (await memory()).db,
    { item: id, after, because: '' },
    {
      who: 'your-ai',
      how: 'your AI',
      now,
      aiChange: change,
      lines: { [field]: entry },
      undo: false
    }
  );
}

/** Close an open item: done, or no longer needed. */
export async function prepareClose(
  id: string,
  how: 'done' | 'not-needed',
  note: string | undefined,
  now = new Date()
): Promise<Prepared> {
  if (!(await aiSeesList())) return { said: LIST_OFF };
  const k = await openItem(id);
  if (typeof k === 'string') return { said: k };
  // Learned from an Undo: the user wants to be asked before this kind of close.
  if (await askFirst(k)) return { said: ASK_FIRST };
  const kept = await keptNote(note);
  const change: AiChange = {
    kind: 'close',
    at: now.toISOString(),
    how,
    ...(kept ? { note: kept } : {}),
    before: before(k)
  };
  const entry = `Closed by your AI: ${how === 'done' ? 'done' : 'not needed'}${kept ? `. Its note: "${kept}"` : ''}`;
  return {
    said: `Closed ${id} as ${how === 'done' ? 'done' : 'not needed'}. The user sees it on Your list as closed by their AI, with Undo.`,
    write: async () => {
      change.truth = await aiSays(
        id,
        'item.status',
        { status: how === 'done' ? 'done' : 'dismissed' },
        how === 'done' ? 'Your AI closed it as done.' : 'Your AI closed it as not needed.',
        now
      );
      await aiWrites(id, { status: how === 'done' ? 'done' : 'dropped' }, change, entry, now);
    }
  };
}

/** Set or clear an open item's due date. A day stays a day, with no time; a time is an instant. */
export async function prepareDue(
  id: string,
  when: string,
  note: string | undefined,
  now = new Date()
): Promise<Prepared> {
  if (!(await aiSeesList())) return { said: LIST_OFF };
  const read = readDue(when);
  if (!read)
    return {
      said: `Uuli could not read "${when}" as a date. Use 2026-11-28 for a day, 2026-11-28T17:00 for a time, or none.`
    };
  const due = read === 'none' ? null : read;
  const k = await openItem(id);
  if (typeof k === 'string') return { said: k };
  const kept = await keptNote(note);
  const change: AiChange = {
    kind: 'due',
    at: now.toISOString(),
    // Your list says this date in the Mac's zone, so a day is kept as its local midnight.
    due: due ? dueStart(due).toISOString() : null,
    ...(kept ? { note: kept } : {}),
    before: before(k)
  };
  const said = due ? `due ${sayDay(due, now)}` : 'no due date';
  const entry = `Your AI set it to ${said}${kept ? `. Its note: "${kept}"` : ''}`;
  return {
    said: `Set ${id} to ${said}. The user sees it on Your list as changed by their AI, with Undo.`,
    write: async () => {
      change.truth = await aiSays(id, 'item.due', { due }, `Your AI set it to ${said}.`, now);
      await aiWrites(id, { due }, change, entry, now);
    }
  };
}

/** The items the AI changed in the last week that the user has not undone or accepted. */
export async function aiChanges(now = new Date()): Promise<Keeper[]> {
  const since = now.getTime() - AI_CHANGE_DAYS * 86_400_000;
  const at = (k: Keeper) => Date.parse(k.ai_change?.at ?? '');
  // The list as the truth layer holds it: each item the AI changed, newest change first.
  return (await listRows({ status: 'all' }, { now }))
    .filter((k) => k.ai_change && at(k) > since)
    .sort((a, b) => at(b) - at(a))
    .slice(0, 100);
}

/** What the AI is told when the user asked to be checked with before this close. */
export const ASK_FIRST =
  'The user asked their AI to check with them before closing this kind of item. Ask them first, then they can close it in Uuli.';

const firstName = (s: string | null) => (s ?? '').trim().split(/\s+/)[0].toLowerCase();

type CloseCheck = Extract<Effect, { kind: 'close-check' }>;

/** Whether a close check covers this item: its kind, and its person when the check names one. */
function coveredBy(k: Pick<Keeper, 'who' | 'kind'>, checks: CloseCheck[]): boolean {
  return checks.some(
    (c) => c.itemKind === k.kind && (!c.who || firstName(c.who) === firstName(k.who))
  );
}

/** Whether the picture holds a close check for this item. Unreadable means none; Undo remains. */
async function askFirst(k: Keeper): Promise<boolean> {
  const picture = await readPicture().catch(() => ({ lines: [] }));
  const checks = picture.lines.flatMap((l) =>
    l.effects.filter((e): e is CloseCheck => e.kind === 'close-check')
  );
  return coveredBy(k, checks);
}

/**
 * Undo the AI's change. Undoing a close teaches Uuli to have the AI check first next time; the
 * lesson's line comes back for the screen.
 */
export async function undoAiChange(
  id: string,
  now = new Date()
): Promise<{ ok: boolean; learned?: Learned }> {
  const out = await putBack(id, now);
  if (!out.ok || out.kind !== 'close' || !out.item) return { ok: out.ok };
  const lesson = await learn(closeLesson(out.item.who, out.item.kind), now).catch(() => null);
  return { ok: true, ...(lesson ? { learned: { id: lesson.id, text: lesson.text } } : {}) };
}

async function putBack(
  id: string,
  now: Date
): Promise<{ ok: boolean; kind?: AiChange['kind']; item?: Keeper }> {
  const db = (await memory()).db;
  const k = await listRow(id, { now });
  const was = k?.ai_change?.before;
  if (!k || !was) return { ok: false };
  // The user's word the AI gave goes back with exactly what that action did.
  const truth = k.ai_change?.truth;
  if (truth)
    await undo(truth).catch((e: unknown) => console.error('uuli: could not undo an AI change', e));
  await db.query(
    `update keepers set status = $2, due = $3::timestamptz, due_day = $4::date,
       ask_again = $5, ai_change = null, history = history || $6::jsonb
     where id = $1`,
    [
      id,
      was.status,
      was.due,
      // A change with no day in `before` had a time or no date.
      was.due_day ?? null,
      was.ask_again,
      JSON.stringify([{ at: now.toISOString(), change: 'You undid what your AI changed' }])
    ]
  );
  return { ok: true, kind: k.ai_change!.kind, item: k };
}

/** "Looks right": the change stays and leaves "Your AI changed". */
export async function acceptAiChange(id: string): Promise<void> {
  await (await memory()).db.query(`update keepers set ai_change = null where id = $1`, [id]);
}
