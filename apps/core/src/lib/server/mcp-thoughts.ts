import { fullTextAllowed } from './mcp-grants.ts';
// What the user's connected AI may save to Uuli over MCP
// (docs/decisions/2026-12-01_your-ai-saves-to-uuli.md): a thought the user tells their AI becomes
// something they told Uuli, the user's claim in the truth layer, the same as a chat's Noted line. Their AI may also
// change one, forget one, list them and count them. The tools carry Open Brain's names, so an
// Open Brain user's prompts keep working.
//
// Off unless "Let my AI save to Uuli" is on. Every save passes the door like anything the user
// types, so a never-store rule or a pasted key keeps it out. Each tool works out its change first
// (`prepare`), the MCP server records the answer in the ledger, and only then is it written. Every
// change is kept in the `ai-thoughts` setting for 7 days, so the user sees it with Undo. What the
// reads give is sealed by the tool's gate; a thought is the user's own words, names as written.
import { randomUUID } from 'node:crypto';
import { dueStart, readDue, type AccessChoice, type Claim, type EventId } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import { judge } from './core/door.ts';
import type { Gate, Value } from './gate/index.ts';
import type { PassagePart } from './gate/types.ts';
import type { Prepared } from './mcp-writes.ts';
import { remember } from './watch/keepers.ts';
import { apply, undo, type TruthOp } from './truth/apply.ts';
import { toldHandle } from './truth/formed.ts';
import { nearestClaims } from './truth/near.ts';
import { addedBy, ended, standing } from './truth/now.ts';
import { toldUuli } from './truth/bind.ts';
import { logYou, YOU } from './you.ts';
import { applyChange } from './watch/item-state.ts';

/** The longest thought kept, in characters. */
export const THOUGHT_MAX = 4_000;
/** How long a change by the user's AI shows with Undo. */
export const THOUGHT_CHANGE_DAYS = 7;
/** How many changes the setting keeps. */
const CHANGES_KEPT = 300;
const SETTING = 'ai-thoughts';

export const SAVES_OFF =
  '“Let my AI save to Uuli” is turned off. Enable it in Uuli Settings > AI connections > Sharing & tools.';

/** Whether "Let my AI save to Uuli" is on. Absent counts as off. */
export async function aiSaves(): Promise<boolean> {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return access?.aiSaves === true;
}

/** Whether "Let my AI read the full text" is on. Absent counts as off. */
export async function aiReadsText(): Promise<boolean> {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return fullTextAllowed(access);
}

/** One change the user's AI made, kept for Undo. */
export interface ThoughtChange {
  id: string;
  kind: 'save' | 'update' | 'forget';
  at: string;
  /** The thought's id as the AI was given it: the one it wrote (save, update) or took away (forget). */
  thought: string;
  text: string;
  /** False when the same words were already kept: Undo leaves that thought. */
  fresh: boolean;
  /** For an update, the thought it replaced. */
  replaced?: { id: string };
  /** A list item made for a thought with a due date. */
  keeper?: string;
  undone?: string;
  /** The truth layer's change it made (`truth_changes`), so Undo takes back exactly that. */
  truth?: number | null;
}

/** Collapses whitespace and cuts a thought to `THOUGHT_MAX`. */
export function thoughtText(content: string): string {
  return content.replace(/\s+/g, ' ').trim().slice(0, THOUGHT_MAX);
}

async function record(change: ThoughtChange): Promise<void> {
  await (
    await memory()
  ).mergeSetting(SETTING, {}, { field: 'changes', append: [change], keep: CHANGES_KEPT });
}

/** The user's AI's changes still shown with Undo, newest first. */
export async function thoughtChanges(now = new Date()): Promise<ThoughtChange[]> {
  const s = await (await memory()).getSetting<{ changes?: ThoughtChange[] }>(SETTING);
  const since = now.getTime() - THOUGHT_CHANGE_DAYS * 86_400_000;
  return (s?.changes ?? []).filter((c) => !c.undone && Date.parse(c.at) >= since).reverse();
}

/** Where a claim the user made came from, by the action that added it, as `thoughtOrigin` says it. */
const ORIGIN_OF_ACTION: Record<string, string> = {
  'ai-save': 'your AI',
  'ai-update': 'your AI',
  'chat-fix': 'a chat with Uuli',
  chose: 'a chat with Uuli',
  told: 'a chat with Uuli',
  import: 'an import',
  'not-right': 'a correction',
  'thats-wrong': 'a correction',
  'still-right': 'a correction',
  answer: 'a correction'
};

/** The thought's id as the AI is given it: the handle it was kept under, else the claim's own. */
const thoughtId = (c: Claim): string => c.handle ?? c.id;

/** Which claims a thought id names: a claim id, or the handle a thought was kept under. */
const byThought = (id: string) => (id.startsWith('c:') ? { ids: [id] } : { handles: [id] });

/** The user's own claim a thought id names: a claim id, or the handle it was kept under. */
async function claimOfThought(id: string): Promise<Claim | null> {
  const found = await standing(byThought(id));
  return found.find((c) => c.source === 'you' && c.slot === null) ?? null;
}

/**
 * Writes a thought as the user's claim through the truth layer's one writer: a new claim, or one
 * that replaces `replaces` (an update, by the id the AI named). Gives the change, for Undo.
 */
async function thoughtClaim(
  text: string,
  at: string,
  opts: { replaces?: Claim | null; evidence?: EventId[] } = {}
): Promise<number | null> {
  const claim = {
    subject: 'self' as const,
    text,
    words: text,
    wordsBy: 'you' as const,
    source: 'you' as const,
    force: 'settles' as const,
    bound: 'sure' as const,
    saidAt: at,
    receipts: [{ source: 'capture', detail: 'your AI' }],
    // The logged telling it rests on, for `why_believe`.
    evidence: opts.evidence ?? [],
    handle: toldHandle(text)
  };
  const ops: TruthOp[] = opts.replaces
    ? [{ op: 'supersede', target: opts.replaces.id, claim }]
    : [{ op: 'add', claim }];
  return (await apply(opts.replaces ? 'ai-update' : 'ai-save', ops)).change;
}

/** A thought as it leaves: the user's own words, names as they wrote them. */
const thoughtWords = (text: string): PassagePart => ({ passage: text, mine: true });

/**
 * What a claim rests on, for `why_believe`, by the id the AI was given (a claim's, or the one a
 * thought was kept under): who wrote it, when, and its sources by kind and time, never their
 * words. A line the user replaced is gone; one the rules hold gives nothing more.
 */
export async function whyBelieve(id: string, gate: Gate): Promise<Value> {
  const q = byThought(id);
  const [c] = [...(await standing(q)), ...(await ended(q))].filter((x) => x.slot === null);
  if (!c) return `Uuli holds nothing with the id ${id} now.`;
  if (!(await gate.keep([{ text: c.text }])).length) return `Uuli cannot say more about ${id}.`;
  const mem = await memory();
  const events = c.evidence.length
    ? (
        await mem.db.query<{ id: string; source: string; kind: string; at: Date }>(
          `select id, source, kind, at from events where id = any($1) order by at`,
          [c.evidence]
        )
      ).rows
    : [];
  const action = (await addedBy([c.id])).get(c.id) ?? '';
  return {
    thought: c.source === 'you' ? thoughtWords(c.words ?? c.text) : c.text,
    status: c.status,
    since: c.validFrom ?? c.saidAt,
    ...(c.validTo ? { until: c.validTo } : {}),
    written_by: c.source === 'you' ? `the user (${ORIGIN_OF_ACTION[action] ?? 'Uuli'})` : c.source,
    rests_on: [
      ...events.map((e) => ({ source: e.source, kind: e.kind, at: e.at.toISOString() })),
      ...c.receipts.map((r) => ({ source: r.source, detail: r.detail }))
    ]
  };
}

/** What the door says of a thought before anything is written: null when it may be kept. */
async function held(text: string): Promise<string | null> {
  const d = await judge(YOU, { words: text });
  return d.action === 'drop' ? (d.category ?? 'custom') : null;
}

const heldSaid = (category: string) =>
  `Uuli did not keep this: it matches the user's rule for "${category}". Nothing was saved.`;

/** Save one thought. With `due`, it also goes on the user's list. */
export async function prepareCapture(
  content: string,
  due: string | undefined,
  now = new Date()
): Promise<Prepared> {
  if (!(await aiSaves())) return { said: SAVES_OFF };
  const text = thoughtText(content);
  if (!text) return { said: 'There was nothing to save.' };
  const category = await held(text);
  if (category) return { said: heldSaid(category) };
  const read = due ? readDue(due) : null;
  if (due && !read)
    return {
      said: `Uuli could not read "${due}" as a date. Use 2026-11-28 for a day, 2026-11-28T17:00 for a time, or leave it out.`
    };
  // Your list says a date in the Mac's zone, so a day is kept as its local midnight.
  const when = read && read !== 'none' ? { due: dueStart(read).toISOString() } : null;
  const mem = await memory();
  const id = toldHandle(text);
  const fresh = !(await claimOfThought(id));
  // A thought replaces an older one only when the AI names it (`update_thought`), never by meaning.
  return {
    said: fresh
      ? `Saved as ${id}${when?.due ? ', and put on their list with its date' : ''}. The user sees it in Uuli as saved by their AI, with Undo.`
      : `Uuli already had this thought (${id}), so it was kept once.`,
    write: async () => {
      const at = now.toISOString();
      const logged = await logYou('capture', { words: text });
      if (!logged.id) return;
      // The thought as the user's claim.
      const truth = fresh ? await thoughtClaim(text, at, { evidence: [logged.id] }) : null;
      let keeper: string | undefined;
      if (when?.due) {
        const r = await remember(mem.db, text, { due: when.due, typed: true, app: 'Your AI' });
        if (r.ok) keeper = r.id;
      }
      await record({
        id: randomUUID(),
        kind: 'save',
        at,
        thought: id,
        text,
        fresh,
        ...(keeper ? { keeper } : {}),
        truth
      });
    }
  };
}

/** The user's own thought with this id, or a line saying why there is none. */
async function ownThought(id: string): Promise<Claim | string> {
  return (
    (await claimOfThought(id)) ??
    `Uuli has no saved thought with the id ${id}. Call list_thoughts or search_thoughts for the ids.`
  );
}

/** Replace one thought's words. The old one ends, so recall can still say what changed. */
export async function prepareUpdate(
  id: string,
  content: string,
  now = new Date()
): Promise<Prepared> {
  if (!(await aiSaves())) return { said: SAVES_OFF };
  const old = await ownThought(id);
  if (typeof old === 'string') return { said: old };
  const text = thoughtText(content);
  if (!text) return { said: 'There were no new words, so nothing changed.' };
  if (text === (old.words ?? old.text))
    return { said: 'Those are the same words, so nothing changed.' };
  const category = await held(text);
  if (category) return { said: heldSaid(category) };
  const next = toldHandle(text);
  const fresh = !(await claimOfThought(next));
  return {
    said: `Changed ${id}; it is now ${next}. The user sees the change in Uuli, with Undo.`,
    write: async () => {
      const at = now.toISOString();
      const logged = await logYou('capture', { words: text, replaces: id });
      if (!logged.id) return;
      // The new words replace the old claim, by id.
      const truth = await thoughtClaim(text, at, { replaces: old, evidence: [logged.id] });
      await record({
        id: randomUUID(),
        kind: 'update',
        at,
        thought: next,
        text,
        fresh,
        replaced: { id },
        truth
      });
    }
  };
}

/** Forget one thought. Undo puts it back as it was. */
export async function prepareForget(id: string, now = new Date()): Promise<Prepared> {
  if (!(await aiSaves())) return { said: SAVES_OFF };
  const b = await ownThought(id);
  if (typeof b === 'string') return { said: b };
  return {
    said: `Forgot ${id}. The user sees it in Uuli as forgotten by their AI, with Undo.`,
    write: async () => {
      await logYou('forget-thought', { thought: id });
      // Its claim is retired through the truth layer; Undo puts it back.
      const truth = (await apply('ai-forget', [{ op: 'retire', target: b.id }])).change;
      await record({
        id: randomUUID(),
        kind: 'forget',
        at: now.toISOString(),
        thought: id,
        text: b.words ?? b.text,
        fresh: true,
        truth
      });
    }
  };
}

/** Undo one change by the user's AI. False when there is no such change or it was undone. */
export async function undoThoughtChange(changeId: string, now = new Date()): Promise<boolean> {
  const mem = await memory();
  const s = await mem.getSetting<{ changes?: ThoughtChange[] }>(SETTING);
  const c = (s?.changes ?? []).find((x) => x.id === changeId);
  if (!c || c.undone) return false;
  await logYou('undo-ai-thought', { change: changeId });
  // What the change did to the claims, taken back exactly.
  if (c.truth)
    await undo(c.truth).catch((e: unknown) =>
      console.error('uuli: could not undo a thought claim', e)
    );
  // The list item the thought made leaves the list through the list's one writer; its claim went
  // with the change above, so this is no new word of the user's.
  if (c.keeper)
    await applyChange(
      mem.db,
      { item: c.keeper, after: { status: 'dropped' }, because: '' },
      {
        who: 'you',
        how: 'you undid what your AI saved',
        now,
        undo: false
      }
    );
  const changes = (s?.changes ?? []).map((x) =>
    x.id === changeId ? { ...x, undone: now.toISOString() } : x
  );
  await mem.mergeSetting(SETTING, { changes });
  return true;
}

/** One saved thought as the AI is given it. */
export type ThoughtLine = {
  id: string;
  text: PassagePart;
  saved: string;
  from: string;
  status?: string;
};

/** The user's own standing claims (what they told Uuli, however), each with where it came from. */
async function ownClaims(): Promise<{ c: Claim; from: string }[]> {
  const rows = (await standing({ sources: ['you'], slots: [null] })).filter(toldUuli);
  const actions = await addedBy(rows.map((c) => c.id));
  return rows.map((c) => ({ c, from: ORIGIN_OF_ACTION[actions.get(c.id) ?? ''] ?? 'Uuli' }));
}

/**
 * What the user told Uuli, as it stands (the truth layer), newest first: the last `days` (all when
 * left out), or the nearest in meaning to `about`. A line they replaced is not given. The tool's
 * gate judges each line with the rules as they are now.
 */
export async function listThoughts(
  opts: { days?: number; about?: string; limit?: number },
  now = new Date()
): Promise<ThoughtLine[]> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  let rows = await ownClaims();
  if (opts.about?.trim()) {
    const near = await nearestClaims(
      rows.map((r) => r.c),
      await embedOne(opts.about, { query: true })
    );
    const order = new Map(near.map((n, i) => [n.claim.id, i]));
    rows = [...rows].sort((a, b) => (order.get(a.c.id) ?? 0) - (order.get(b.c.id) ?? 0));
  } else rows = [...rows].sort((a, b) => b.c.saidAt.localeCompare(a.c.saidAt));
  if (opts.days) {
    const since = now.getTime() - opts.days * 86_400_000;
    rows = rows.filter((r) => Date.parse(r.c.saidAt) >= since);
  }
  return rows.slice(0, limit).map(({ c, from }) => ({
    id: thoughtId(c),
    text: thoughtWords(c.words ?? c.text),
    saved: c.saidAt,
    from,
    ...(c.status === 'standing' ? {} : { status: c.status })
  }));
}

/** Counts only: how many thoughts stand, by month and by where they came from. */
export async function thoughtStats(): Promise<{
  total: number;
  by_month: Record<string, number>;
  by_origin: Record<string, number>;
  first?: string;
  last?: string;
}> {
  const rows = await ownClaims();
  const by_month: Record<string, number> = {};
  const by_origin: Record<string, number> = {};
  let first: string | undefined;
  let last: string | undefined;
  for (const { c, from } of rows) {
    const m = c.saidAt.slice(0, 7);
    by_month[m] = (by_month[m] ?? 0) + 1;
    by_origin[from] = (by_origin[from] ?? 0) + 1;
    if (!first || c.saidAt < first) first = c.saidAt;
    if (!last || c.saidAt > last) last = c.saidAt;
  }
  return {
    total: rows.length,
    by_month: Object.fromEntries(Object.entries(by_month).sort()),
    by_origin,
    ...(first ? { first, last } : {})
  };
}
