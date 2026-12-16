// What a chat learned and what the user told Uuli, as What you told Uuli lists it. Lines chats
// learned before 9 Dec 2026 stay as claims of the chat's until the user says "That's me"; no chat
// learns a new one this way now (a chat keeps what the user tells it with the note tool). Lines the
// secrets check names later are removed (`purgeNeverStoredLearned`).
import { shownTitle } from './chat-privacy.ts';
import { apply, type NewClaim, type TruthOp } from './truth/apply.ts';
import {
  changeThatAdded,
  NOT_RIGHT,
  ofCare,
  onlyNotRight,
  replacedBy,
  toldUuli,
  undoChange
} from './truth/bind.ts';
import { reviseTellings, toldHandle } from './truth/formed.ts';
import { claimsById, everyUnder, standing } from './truth/now.ts';
import { deleteToldLines } from './truth/sweep.ts';
import type { Tx } from '@uuli/memory';
import type { Claim, EventId, LineStatus } from '@uuli/contract';
import { decideText, rulesFor } from '@uuli/funnel';
import { memory, type LoggedEvent } from '@uuli/memory';
import { toldDay } from '#lib/told-day.ts';
import { openMatcher } from './gate/match.ts';
import { keepTold } from './you-told.ts';
import { logYou } from './you.ts';

/** The one writer of learned lines: every claim a chat taught has this source. */
export const LEARNED_BY = 'uuli.chat';

/** The setting that turns learning on. Memory's dev reset keeps it by this name. */
export const LEARN_SETTING = 'learn-chats';

/** The `you` event a kept line is logged as; a learned line's evidence names these events. */
const LEARNED_EVENT = 'learned';

/** Whether the user turned learning from chats on. Off until they do. */
export async function learningOn(): Promise<boolean> {
  return (await learningMode()) === 'automatic';
}

// A missing preference permits a local suggestion, never automatic saving. Keep explicit opt-outs.
export async function learningMode() {
  const choice = await (await memory()).getSetting<boolean | 'ask'>(LEARN_SETTING);
  return choice === true ? 'automatic' : choice === false ? 'manual' : 'ask';
}

/** A line Uuli kept: its handle, its words, and the `learned` event this turn logged. */
export interface Learned {
  id: string;
  statement: string;
  /** Undo on the chat's "Learned" takes back this event only, so a line taught before stays. */
  event: string;
}

/**
 * One more telling kept on the learned line its statement names, as chats kept lines before 9 Dec
 * 2026, with no check of its own: for fixtures and tests that need a line a chat once learned. No
 * chat calls it. Null when the telling could not be logged.
 */
export async function keepTelling(
  t: { statement: string; kind: string; quote: string },
  at: { chat: string; message: string }
): Promise<Learned | null> {
  const id = toldHandle(t.statement, 'chat');
  const logged = await logYou(LEARNED_EVENT, {
    ...t,
    chat: at.chat,
    message: at.message
  });
  if (!logged.id) return null;
  const held = await standing({ handles: [id] });
  const line = held.find((c) => c.source === 'you') ?? held.find((c) => c.source === LEARNED_BY);
  await syncLearned(id, [...(line?.evidence ?? []), logged.id], await learnedEvents());
  return { id, statement: t.statement, event: logged.id };
}

/**
 * A learned line as the claim of the chat's (`LEARNED_BY`) under its handle, from its tellings
 * (`learned` events, oldest first), in the words of the newest: Uuli's line until the user says
 * "That's me". A line told again replaces its claim (same writer); a line left with no telling is
 * retired. One the user made their own keeps their claim, which gains or loses the tellings. One
 * they replaced is left to them. Through the truth layer's one writer.
 */
async function syncLearned(
  handle: string,
  tellings: string[],
  logged: Map<string, LoggedEvent>
): Promise<void> {
  const held = await standing({ handles: [handle] });
  const mine = held.find((c) => c.source === 'you');
  if (mine) {
    await reviseTellings(mine, tellings);
    return;
  }
  if (held.some((c) => c.source !== LEARNED_BY)) return;
  const [now] = held;
  const told = tellings.flatMap((id) => logged.get(id) ?? []);
  const newest = told.at(-1);
  const ops: TruthOp[] = [];
  if (!newest) {
    for (const c of held) ops.push({ op: 'retire', target: c.id });
  } else {
    // The log is read back as JSON, so each field is checked before it is trusted.
    const { statement, chat } = newest.body;
    const text = typeof statement === 'string' ? statement : (now?.text ?? '');
    // Uuli's line in its own words: the quote it was learned from stays in the log.
    const words = null;
    const claim: NewClaim = {
      subject: 'self',
      text,
      words,
      wordsBy: words ? 'you' : null,
      source: LEARNED_BY as `uuli.${string}`,
      force: 'states',
      bound: 'sure',
      saidAt: newest.at,
      validFrom: told[0].at,
      // Its tellings, so What you told Uuli finds the chat a line came from.
      evidence: told.map((e) => e.id as EventId),
      receipts: await receiptsOf(chat, newest.at),
      handle
    };
    const same = (c: Claim) =>
      c.text === claim.text &&
      c.words === claim.words &&
      c.evidence.join(' ') === claim.evidence!.join(' ');
    if (!now) ops.push({ op: 'add', claim });
    else if (!same(now)) ops.push({ op: 'supersede', target: now.id, claim });
  }
  if (ops.length)
    await apply('learned', ops).catch((e: unknown) =>
      console.error('uuli: could not keep a learned line as a claim', e)
    );
}

/** One row of "What you told Uuli": a line a chat taught, or the words of a "That's wrong". */
export interface ToldRow {
  /** The handle its line is kept under (`you:`, `chat:`), else its claim's id. */
  id: string;
  /** The claim it shows, so Memory lists a correction once (`toldUuli` in `lib/memory/known.ts`). */
  claim: string;
  by: 'you' | 'chat';
  /** A learned line's words (`learnedWords`), or what the user typed with "That's wrong". */
  words: string;
  statement: string;
  /** A rule holds the words or the statement now: both are empty and the row offers Remove only. */
  held: boolean;
  status: LineStatus;
  /** The newest chat still kept that told a learned line, or null. */
  chat: string | null;
  /** ISO time of the linked telling, else the newest telling, else when last told. */
  at: string;
  /**
   * The lines of Uuli's this one corrected, as they read: each claim and its words, so the row
   * says what it corrected. A line's words are empty when a rule holds them now.
   */
  replaced?: { claim: string; text: string }[];
}

/** The `learned` events, by id. */
async function learnedEvents() {
  const events = await (await memory()).events({ sources: ['you'], kinds: [LEARNED_EVENT] });
  return new Map(events.map((e) => [e.id, e]));
}

/** A learned line as it is shown and sent. */
export interface LearnedWords {
  /**
   * The statement the AI wrote and the user kept. No code decides that a quote says no more than
   * it (that was a word test), so the quote stays on its event and never goes out as theirs.
   */
  words: string;
  /** Always the statement now; `quote` stays in the type for the picture's readers. */
  from: 'quote' | 'statement';
  /** Null: only a quote carried its own vector. */
  vector: number[] | null;
  /** Its tellings, newest first; a chat may since have been deleted. */
  tellings: { chat: string | null; at: string }[];
}

/** Each line's words, in the order given, from one read of the `learned` events. */
export async function learnedWords(
  lines: Pick<Claim, 'text' | 'evidence'>[]
): Promise<LearnedWords[]> {
  if (!lines.length) return [];
  const events = await learnedEvents();
  return lines.map((c) => {
    const told = c.evidence.flatMap((id) => events.get(id) ?? []);
    return {
      words: c.text,
      from: 'statement' as const,
      vector: null,
      tellings: told
        .map((e) => ({ chat: typeof e.body.chat === 'string' ? e.body.chat : null, at: e.at }))
        .reverse()
    };
  });
}

/** A told line as the exit guard judges it. */
interface ToldText {
  words: string;
  vector?: number[] | null;
  statement: string;
}

/** The told lines the never-say rules let out now: both the words and the statement must pass. */
async function guardTold<T extends ToldText>(rows: T[]): Promise<T[]> {
  if (rows.length === 0) return [];
  const matcher = await openMatcher();
  const byWords = await matcher.judge(rows.map((r) => ({ text: r.words, vector: r.vector })));
  const passed = rows.filter((_, i) => byWords[i] === null);
  const byStatement = await matcher.judge(passed.map((r) => ({ text: r.statement })));
  return passed.filter((_, i) => byStatement[i] === null);
}

/** A row's id: the handle its line is kept under, else its claim's own id. */
const rowId = (c: Claim): string =>
  c.handle && /^(you|chat|care):/.test(c.handle) ? c.handle : c.id;

/** The claims a row id names, as they stand: by handle, or by a claim's id. */
const namedBy = (id: string) => standing(id.startsWith('c:') ? { ids: [id] } : { handles: [id] });

/**
 * What you told Uuli, newest first, as the truth layer holds it: the user's own claims and the
 * lines chats learned that stand (a line they replaced is gone, their word in its place). A row
 * `guardTold` holds keeps its place with no words. A line that has ended (a day note whose day
 * passed) is no longer listed. A row's id is the handle its line was kept under, for its buttons.
 */
export async function learnedList(): Promise<ToldRow[]> {
  const told = (await standing({ sources: ['you', LEARNED_BY], slots: [null] })).filter(
    (c) => toldUuli(c) || ofCare(c)
  );
  // A correction always shows, linked to the line of Uuli's it replaced, even one with no words of
  // theirs ("You said this is not right"): the guess is gone from every other screen, and here the
  // user sees what they corrected (docs/decisions/2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md).
  const claims = told;
  const replacedBy = await replacedLines(claims.map((c) => c.id));
  const events = await learnedEvents();
  const tellingsOf = (c: Claim) =>
    c.evidence
      .flatMap((id) => events.get(id) ?? [])
      .map((e) => ({ chat: typeof e.body.chat === 'string' ? e.body.chat : null, at: e.at }))
      .reverse();
  // A deleted chat keeps what it taught, so a line may name a chat that is gone: it opens none.
  const chatsLeft = await keptChats(
    claims.flatMap((c) => tellingsOf(c).flatMap((t) => t.chat ?? []))
  );
  const rows = claims
    .map((c) => {
      const learned = c.source === LEARNED_BY;
      const madeMine = !learned && c.receipts.some((r) => r.detail === 'learned');
      const wrong = onlyNotRight(c);
      const tellings = tellingsOf(c);
      // The day shown and the chat opened come from one telling: the newest whose chat is kept.
      const linked = tellings.find((t) => t.chat !== null && chatsLeft.has(t.chat));
      const row: ToldRow = {
        id: rowId(c),
        claim: c.id,
        by: learned || madeMine ? 'chat' : 'you',
        words: wrong ? c.text.slice(NOT_RIGHT.length) : c.words?.trim() || c.text,
        statement: c.text,
        held: false,
        status: wrong ? 'corrected' : learned ? 'heard' : 'confirmed',
        chat: linked?.chat ?? null,
        at: (linked ?? tellings[0])?.at ?? c.saidAt,
        ...(replacedBy.has(c.id) ? { replaced: replacedBy.get(c.id)! } : {})
      };
      return { row, vector: null };
    })
    .sort((a, b) => Date.parse(b.row.at) - Date.parse(a.row.at));
  const kept = await guardTold(
    rows.map((r) => ({ ...r, words: r.row.words, statement: r.row.statement }))
  );
  const passed = new Set(kept.map((k) => k.row));
  // What a correction replaced is judged by the rules as they are now, like the row's own words.
  const was = rows.flatMap(({ row }) => row.replaced ?? []);
  const wasKept = new Set(
    (await guardTold(was.map((row) => ({ row, words: row.text, statement: row.text })))).map(
      (k) => k.row
    )
  );
  return rows.map(({ row }): ToldRow => {
    const shown = row.replaced
      ? { ...row, replaced: row.replaced.map((p) => (wasKept.has(p) ? p : { ...p, text: '' })) }
      : row;
    return passed.has(row) ? shown : { ...shown, words: '', statement: '', held: true };
  });
}

/**
 * The line of Uuli's each of `ids` replaced, as it read, by the replacing claim's id: a "Not
 * right?" on Memory, "That's wrong" on an answer, or a chat's correction. Only lines that were not
 * the user's own: correcting their own line is a new telling, not a correction.
 */
async function replacedLines(
  ids: string[]
): Promise<Map<string, { claim: string; text: string }[]>> {
  const out = new Map<string, { claim: string; text: string }[]>();
  if (!ids.length) return out;
  const links = [...(await replacedBy(ids))].flatMap(([from, tos]) =>
    tos.map((to) => ({ from, to }))
  );
  const old = new Map((await claimsById(links.map((l) => l.to))).map((c) => [c.id as string, c]));
  for (const l of links) {
    const c = old.get(l.to);
    if (!c || c.source === 'you') continue;
    const list = out.get(l.from) ?? [];
    if (!list.some((p) => p.claim === c.id)) list.push({ claim: c.id, text: c.text });
    out.set(l.from, list);
  }
  return out;
}

/** Marks a learned line "That's me", so the user's AI may hear it. Returns its old status. */
export async function confirmLearned(
  id: string
): Promise<
  { status: 'confirmed'; was: LineStatus } | { status: 'missing' } | { status: 'not-learned' }
> {
  const held = await namedBy(id);
  const line = held.find((c) => c.source === LEARNED_BY);
  if (!line) {
    const mine = held.find((c) => c.source === 'you');
    if (!mine) return { status: 'missing' };
    return madeTheirs(mine) ? { status: 'confirmed', was: 'confirmed' } : { status: 'not-learned' };
  }
  // "That's me": the user says the line themselves, so their claim replaces the chat's, by id.
  await apply('thats-me', [
    {
      op: 'supersede',
      target: line.id,
      claim: {
        subject: line.subject,
        text: line.text,
        words: line.words,
        wordsBy: 'you',
        source: 'you',
        force: 'settles',
        bound: 'exact',
        // A line a chat learned, now theirs: said without an age, as it was.
        receipts: [{ source: 'chat', detail: 'learned' }],
        evidence: line.evidence,
        handle: line.handle ?? null
      }
    }
  ]).catch((e: unknown) => console.error("uuli: could not keep That's me as a claim", e));
  return { status: 'confirmed', was: 'heard' };
}

/** A line a chat learned that the user made their own with "That's me". */
const madeTheirs = (c: Claim) =>
  c.source === 'you' && c.receipts.some((r) => r.source === 'chat' && r.detail === 'learned');

/** Undo on "That's me": a learned line marked That's me goes back to what it was. */
export async function unconfirmLearned(
  id: string
): Promise<'undone' | 'missing' | 'not-learned' | 'not-confirmed'> {
  const held = await namedBy(id);
  if (!held.length) return 'missing';
  const mine = held.find(madeTheirs);
  if (!mine) return held.some((c) => c.source === LEARNED_BY) ? 'not-confirmed' : 'not-learned';
  // The claim "That's me" made goes back, with exactly what that action did.
  const change = await changeThatAdded(mine.id);
  if (change) await undoChange(change).catch(() => {});
  return 'undone';
}

/** Deletes these lines' claims and every event they rest on, so the user's words leave the log too. */
async function dropWithEvidence(handles: string[], ids: string[] = []): Promise<void> {
  const events = await deleteToldLines(handles, ids);
  await (await memory()).deleteEvents(events);
}

/**
 * Takes a "That's wrong"'s words out of the other place it kept them: its `correction` events,
 * found by the handle their words give (`toldHandle`).
 */
async function dropTheirWords(handles: ReadonlySet<string>): Promise<void> {
  if (!handles.size) return;
  const mem = await memory();
  const theirs = (words: unknown) => typeof words === 'string' && handles.has(toldHandle(words));
  const said = await mem.events({ sources: ['you'], kinds: ['correction'] });
  await mem.deleteEvents(said.filter((e) => theirs(e.body.words)).map((e) => e.id));
}

/**
 * Remove: takes each line, its events, and every other copy of the user's own words: its claims
 * go whole, so what they replaced stays replaced. A row is named by the handle its line was kept
 * under, or by its claim's id. Nothing is removed when any id names nothing, or a line that is not
 * the user's own or a learned line.
 */
export async function removeTold(ids: string[]): Promise<'removed' | 'missing' | 'not-told'> {
  const claims: Claim[] = [];
  for (const id of ids) {
    const held = await namedBy(id);
    if (!held.length) return 'missing';
    if (held.some((c) => c.source !== 'you' && c.source !== LEARNED_BY)) return 'not-told';
    claims.push(...held);
  }
  const handles = [...new Set(claims.flatMap((c) => (c.handle ? [c.handle] : [])))];
  await dropWithEvidence(
    handles,
    claims.map((c) => c.id)
  );
  // The words of a "That's wrong", wherever else they were kept.
  await dropTheirWords(
    new Set(claims.filter((c) => c.source === 'you').map((c) => toldHandle(c.words ?? c.text)))
  );
  return 'removed';
}

/**
 * Edit on a What you told Uuli row: the new words are kept as the user's own, through the door, and
 * then the old line goes. `held` when their own rules keep the new words out; the old line stays.
 */
export async function editTold(
  id: string,
  words: string
): Promise<'edited' | 'missing' | 'not-told' | 'held'> {
  const held = await namedBy(id);
  if (!held.length) return 'missing';
  if (held.some((c) => c.source !== 'you' && c.source !== LEARNED_BY)) return 'not-told';
  // A care's words stay the care's: the card shows the new ones too.
  if (held.some(ofCare)) {
    const { sayItBetter } = await import('./cares/store.ts');
    const r = await sayItBetter(id.slice('care:'.length), words);
    return r.ok ? 'edited' : r.held ? 'held' : 'missing';
  }
  const kept = await keepTold(words, 'told');
  if ('held' in kept) return 'held';
  if (kept.handle !== id) {
    const [replacement] = await standing({ handles: [kept.handle], sources: ['you'] });
    if (replacement)
      await (
        await memory()
      ).db.query('update open_brain_rows set claim_id=$1 where claim_id=any($2)', [
        replacement.id,
        held.map((c) => c.id)
      ]);
    await removeTold([id]);
  }
  return 'edited';
}

/**
 * A learned line's receipt: its chat's title as lists show it while kept ("Private chat, 7 Dec" for
 * a private one, `chat-privacy.ts`), else the telling's day.
 */
async function receiptsOf(chat: unknown, at: string): Promise<Claim['receipts']> {
  const titled = typeof chat === 'string' ? await shownTitle(chat) : null;
  return [{ source: 'chat', detail: titled ?? chatFrom(at) }];
}

/** A deleted chat, named by the day a line was told there: no word of its title. */
const chatFrom = (at: string) => `A chat from ${toldDay(at)}`;

/**
 * For a chat about to be deleted: receipts naming it switch to the telling's day. Reads now and
 * returns the writes for `deleteChat`'s transaction, since a query not through `tx` inside it
 * would hang.
 */
export async function nameChatByDate(chat: string): Promise<(tx: Tx) => Promise<void>> {
  const touched = await touchedBy(await tellingsIn(chat));
  if (!touched.length) return async () => {};
  const logged = await learnedEvents();
  const dated: { claim: Claim; receipts: Claim['receipts'] }[] = [];
  // Earlier claims of each line too: one a later telling replaced still names its chat.
  for (const c of await everyUnder(touched.flatMap((t) => (t.handle ? [t.handle] : [])))) {
    if (c.source !== LEARNED_BY) continue;
    const newest = c.evidence.flatMap((id) => logged.get(id) ?? []).at(-1);
    if (newest?.body.chat === chat)
      dated.push({ claim: c, receipts: [{ source: 'chat', detail: chatFrom(newest.at) }] });
  }
  return async (tx) => {
    for (const { claim, receipts } of dated)
      await reviseTellings(claim, claim.evidence, receipts, tx);
  };
}

/** The learned lines (the chat's, or made the user's own) resting on any of these events. */
async function touchedBy(events: Set<string>): Promise<Claim[]> {
  return (await standing({ sources: ['you', LEARNED_BY], slots: [null] })).filter(
    (c) => c.handle?.startsWith('chat:') && c.evidence.some((id) => events.has(id))
  );
}

/**
 * Takes `learned` events out and keeps each line they touched from the tellings left: its words
 * from the newest left, retired with none left. A line made the user's own keeps their claim.
 */
async function dropTellings(gone: Set<string>, logged: Map<string, LoggedEvent>): Promise<void> {
  const touched = await touchedBy(gone);
  const left = new Map<string, string[]>();
  for (const c of touched)
    if (c.handle)
      left.set(
        c.handle,
        c.evidence.filter((id) => !gone.has(id) && logged.has(id))
      );
  for (const [handle, tellings] of left) await syncLearned(handle, tellings, logged);
  await (await memory()).deleteEvents([...gone]);
}

/**
 * Undo on a chat's "Learned": takes back only that turn's events (`dropTellings`). Nothing changes
 * when any id is not a `learned` event.
 */
export async function undoLearned(events: string[]): Promise<'undone' | 'missing'> {
  const logged = await learnedEvents();
  const gone = new Set<string>(events);
  if ([...logged.keys()].filter((id) => gone.has(id)).length < gone.size) return 'missing';
  await dropTellings(gone, logged);
  return 'undone';
}

/** The ids of the `learned` events told in this chat, read without their bodies or vectors. */
async function tellingsIn(chat: string): Promise<Set<string>> {
  const { rows } = await (
    await memory()
  ).db.query<{ id: string }>(
    `select id from events where source = 'you' and kind = $1 and body->>'chat' = $2`,
    [LEARNED_EVENT, chat]
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether this chat taught something What you told Uuli lists: a learned line or a "That's wrong"
 * said on it. Deleting the chat keeps both; the delete's line says so.
 */
export async function taughtIn(chat: string): Promise<boolean> {
  // What the list shows, as the truth layer holds it.
  const listed = (await standing({ sources: ['you', LEARNED_BY], slots: [null] })).filter(
    (c) => toldUuli(c) || ofCare(c)
  );
  const told = await tellingsIn(chat);
  if (listed.some((c) => c.evidence.some((id) => told.has(id)))) return true;
  // By the handle the words give, as `correctAnswer` keeps them: the same words in two chats are one.
  const handles = new Set(listed.flatMap((c) => (c.handle ? [c.handle] : [])));
  return (await correctionsIn(chat)).some((words) => handles.has(toldHandle(words.trim())));
}

/** The words of each "That's wrong" said on one of this chat's answers. */
async function correctionsIn(chat: string): Promise<string[]> {
  const { rows } = await (
    await memory()
  ).db.query<{ words: string }>(
    `select e.body->>'words' as words from events e join chat_messages m on m.id = e.body->>'message'
     where e.source = 'you' and e.kind = 'correction' and m.chat_id = $1
       and e.body->>'words' is not null`,
    [chat]
  );
  return rows.map((r) => r.words);
}

/** Which of these chats are still kept. */
async function keptChats(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { rows } = await (
    await memory()
  ).db.query<{ id: string }>(`select id from chats where id = any($1)`, [[...new Set(ids)]]);
  return new Set(rows.map((r) => r.id));
}

/**
 * The secrets check, switched on later, takes every learned line it names, by its statement or by
 * a quote it rests on, with every `learned` event of it, so the user's words leave the log too.
 * Returns how many lines went, one each however many times it was told. By word only: a rule of
 * the user's own takes nothing (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
 */
export async function purgeNeverStoredLearned(): Promise<number> {
  const mem = await memory();
  const events = await learnedEvents();
  const lines = (await standing({ sources: [LEARNED_BY], slots: [null] })).filter((c) =>
    c.handle?.startsWith('chat:')
  );
  if (!lines.length) return 0;
  const day = rulesFor('day', await mem.guardrails());
  const byWord = (text: string) => decideText({ text, handles: [] }, day).action === 'drop';
  const gone = lines.filter(
    (c) =>
      byWord(c.text) ||
      c.evidence.some((id) => {
        const quote = events.get(id)?.body.quote;
        return typeof quote === 'string' && byWord(quote);
      })
  );
  await dropWithEvidence(gone.flatMap((c) => (c.handle ? [c.handle] : [])));
  return gone.length;
}

/**
 * Turns learning on or off. With `removeAll`, every learned line goes, with every `learned`
 * event, so nothing a chat taught is left in memory or the log.
 */
export async function setLearning({
  on,
  removeAll,
  ask
}: {
  on: boolean;
  removeAll: boolean;
  ask?: boolean;
}) {
  const mem = await memory();
  await mem.setSetting(LEARN_SETTING, ask && !on ? 'ask' : on);
  if (!removeAll) return;
  await mem.deleteEvents(await deleteToldLines([], [], 'chat:'));
  await mem.deleteEvents([...(await learnedEvents()).keys()]);
}
