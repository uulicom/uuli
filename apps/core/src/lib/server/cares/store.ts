// What the user cares about, in memory's `cares` table. Uuli's side is the score (0 to 100), the
// user's the status. Uuli asks at 50 to 84 and uses a care from 85 or once confirmed; a guess about
// their time is asked once from 50. A yes, "most days" or their own words beat any score; a no
// takes it out.
import { randomUUID } from 'node:crypto';
import type { Claim, ClaimId } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { judge } from '../core/door.ts';
import { apply } from '../truth/apply.ts';
import { standing } from '../truth/now.ts';
import { logYou, YOU } from '../you.ts';
import { areaOf, type Area, type InferredCare } from './infer.ts';
import { ASK_AT, TIME_ASKS, USE_AT, levelOf, type Level } from './level.ts';
import { dueAt, isDue } from './rhythm.ts';

export { ASK_AT, TIME_ASKS, USE_AT, levelOf, sayCare, type Level } from './level.ts';

/** A question skipped this many times waits a month. */
const SKIPS_TO_REST = 2;

export type CareStatus = 'inferred' | 'confirmed' | 'adjusted' | 'declined';

export interface Care {
  id: string;
  area: Area;
  statement: string;
  question: string | null;
  who: string | null;
  evidence: string[];
  score: number;
  status: CareStatus;
  /** How they confirmed it: yes, or most days. */
  answer: 'yes' | 'most' | null;
  your_words: string | null;
  /** The user's claim that holds their words for it ("Not quite"), by id; null with none. */
  words_claim?: string | null;
  skips: number;
  ask_after: string | null;
  /** Who formed it: the rules, the AI, the user's own words, or their answers to questions. */
  by: 'rules' | 'ai' | 'you' | 'questions';
  found: string;
  updated: string;
  answered: string | null;
  /** Days between nudges: 0 never nudges, null has no rhythm (`rhythm.ts`). */
  every_days: number | null;
  /** When the user last did it: Done, or a chat line Uuli noted. */
  last_done: string | null;
  /** When the messages last showed it (staying in touch only). */
  last_seen: string | null;
  /** Not now: no nudge before this. */
  rest_until: string | null;
}

/** A care in two or three words, for a chip or a why line ("Nora", "your evenings"). */
export function careChip(c: Pick<Care, 'id' | 'statement' | 'who'>): string {
  if (c.who) return c.who.trim().split(/\s+/)[0];
  if (c.id === 'time:evenings') return 'your evenings';
  if (c.id === 'time:weekends') return 'your weekends';
  const s = c.statement
    .replace(/ is a big part of your work right now$/, '')
    .replace(/^You make time for /, '');
  return s.length > 32 ? `${s.slice(0, 31).trimEnd()}…` : s;
}

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const fromRow = (r: Care): Care => ({
  ...r,
  found: iso(r.found)!,
  updated: iso(r.updated)!,
  answered: iso(r.answered),
  ask_after: iso(r.ask_after),
  last_done: iso(r.last_done),
  last_seen: iso(r.last_seen),
  rest_until: iso(r.rest_until)
});

/** The handle of the user's own words for a care: one claim of theirs, found again by the care's id. */
export const careHandle = (id: string): string => `care:${id}`;

/** The user's standing words for each of these cares, read by the claim id each row keeps. */
async function wordsFor(cares: Care[]): Promise<Map<string, string>> {
  const bound = cares.filter((c) => c.words_claim);
  if (!bound.length) return new Map();
  const said = await standing({ ids: bound.map((c) => c.words_claim as ClaimId) });
  const byId = new Map<string, string>(said.map((c) => [c.id, c.words ?? c.text]));
  return new Map(
    bound.flatMap((c) => (byId.has(c.words_claim!) ? [[c.id, byId.get(c.words_claim!)!]] : []))
  );
}

/**
 * Cares as the user's words for them stand: "Not quite" keeps the words as the user's claim, bound
 * to the row by id (`words_claim`), so an edit or a Remove under What you told Uuli shows on the
 * card too. A care reworded before that keeps the words on its row.
 */
async function withWords(rows: Care[]): Promise<Care[]> {
  const cares = rows.map(fromRow);
  const words = await wordsFor(cares.filter((c) => c.status !== 'inferred'));
  // With their words removed under What you told Uuli, a reworded care is Uuli's guess again.
  return cares.map((c) =>
    c.status === 'inferred' || c.your_words || !c.words_claim
      ? c
      : words.has(c.id)
        ? { ...c, your_words: words.get(c.id)! }
        : c.status === 'adjusted'
          ? { ...c, status: 'inferred', answered: null }
          : c
  );
}

/** The user's standing claim of words for a care, by the id its row keeps. */
async function wordsClaim(id: string): Promise<Claim | null> {
  const r = await (
    await memory()
  ).db.query<{ words_claim: string | null }>(`select words_claim from cares where id = $1`, [id]);
  const claim = r.rows[0]?.words_claim;
  return claim ? ((await standing({ ids: [claim as ClaimId] }))[0] ?? null) : null;
}

/** Ends the user's words for a care, when it goes back to Uuli's guess or is taken away. */
async function endWords(id: string): Promise<void> {
  const was = await wordsClaim(id);
  if (was) await apply('care-words', [{ op: 'end', target: was.id }]);
  await (await memory()).db.query(`update cares set words_claim = null where id = $1`, [id]);
}

/**
 * Keeps this reading's inferred cares: new ones are added, existing ones take the new evidence
 * and score, answered and declined ones keep their status. One not found again goes, unless
 * skipped or resting: then it stays at score 0 so its skips and rest hold.
 */
export async function syncInferred(cares: InferredCare[], now = new Date()): Promise<void> {
  const db = (await memory()).db;
  await db.transaction(async (tx) => {
    for (const c of cares)
      await tx.query(
        `insert into cares (id, area, statement, question, who, evidence, score, by, found, updated,
           every_days, last_seen)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, 'rules', $8, $8, $9, $10)
         on conflict (id) do update set
           statement = case when cares.status = 'inferred' then excluded.statement else cares.statement end,
           question = excluded.question, who = excluded.who, evidence = excluded.evidence,
           score = excluded.score, updated = excluded.updated,
           every_days = coalesce(cares.every_days, excluded.every_days),
           last_seen = excluded.last_seen`,
        [
          c.id,
          c.area,
          c.statement,
          c.question,
          c.who ?? null,
          JSON.stringify(c.evidence),
          c.score,
          now.toISOString(),
          c.every ?? null,
          c.seen ?? null
        ]
      );
    const faded = `status = 'inferred' and by = 'rules' and not (id = any($1))`;
    // A care with no rest has a null ask_after, which must read as not resting, never as null.
    const skippedOrResting = `(skips > 0 or coalesce(ask_after > $2, false))`;
    const args = [cares.map((c) => c.id), now.toISOString()];
    await tx.query(
      `update cares set score = 0, updated = $2 where ${faded} and ${skippedOrResting}`,
      args
    );
    await tx.query(`delete from cares where ${faded} and not ${skippedOrResting}`, args);
  });
}

/** Every care but the declined and faded ones, sure ones first, then the ones Uuli asks about. */
export async function listCares(): Promise<Care[]> {
  const r = await (
    await memory()
  ).db.query<Care>(
    `select * from cares where status <> 'declined' and not (status = 'inferred' and score = 0)
     order by area, score desc, found`
  );
  return (await withWords(r.rows)).sort((a, b) => rank(a) - rank(b));
}
const LEVEL_ORDER: Record<Level, number> = { sure: 0, asking: 1, watching: 2 };
const rank = (c: Care) =>
  LEVEL_ORDER[levelOf(c)] * 1000 - (c.status === 'inferred' ? c.score : 100);

/** Which areas' answers change the most of what Uuli does, first. */
const AREA_FIRST: Record<Area, number> = {
  time: 0,
  people: 1,
  work: 2,
  joys: 3,
  standards: 4,
  limits: 5
};

/** Questions to ask now: unsure cares not resting, and time guesses until asked `TIME_ASKS`. */
export async function questions(now = new Date(), limit = 3): Promise<Care[]> {
  const r = await (
    await memory()
  ).db.query<Care>(
    `select * from cares where status = 'inferred' and question is not null
       and score >= $1 and (ask_after is null or ask_after <= $3)
       and case when area = 'time' then skips < $4 else score < $2 end`,
    [ASK_AT, USE_AT, now.toISOString(), TIME_ASKS]
  );
  return r.rows
    .map(fromRow)
    .sort((a, b) => AREA_FIRST[a.area] - AREA_FIRST[b.area] || b.score - a.score)
    .slice(0, limit);
}

export type CareAnswer = 'yes' | 'most' | 'no' | 'skip' | 'reopen';

/**
 * The user's answer: yes and most days confirm; no declines; skip waits a day (a month after the
 * second); reopen makes it Uuli's guess again. Words go through `sayItBetter`.
 */
export async function answerCare(
  id: string,
  answer: CareAnswer,
  now = new Date()
): Promise<boolean> {
  const db = (await memory()).db;
  const at = now.toISOString();
  if (answer === 'skip') {
    const r = await db.query(
      `update cares set skips = skips + 1,
         ask_after = $2::timestamptz + case when skips + 1 >= $3 then interval '30 days' else interval '1 day' end
       where id = $1 and status = 'inferred'`,
      [id, at, SKIPS_TO_REST]
    );
    return (r.affectedRows ?? 0) > 0;
  }
  const status: CareStatus =
    answer === 'no' ? 'declined' : answer === 'reopen' ? 'inferred' : 'confirmed';
  // Back to Uuli's guess: the user's words for it end, so no reader keeps them.
  if (answer === 'reopen') await endWords(id);
  const r = await db.query(
    `update cares set status = $2, answer = $3, your_words = case when $2 = 'inferred' then null else your_words end,
       answered = case when $2 = 'inferred' then null else $4::timestamptz end, skips = 0, ask_after = null
     where id = $1`,
    [id, status, answer === 'yes' || answer === 'most' ? answer : null, at]
  );
  return (r.affectedRows ?? 0) > 0;
}

/** How a care stood before the user said no to it: what that no's Undo puts back. */
export type CareWas = Pick<Care, 'status' | 'answer' | 'answered' | 'skips' | 'ask_after'>;

/** Undo on a no: puts back the answer, skips and rest a no cleared. False unless declined. */
export async function undoDecline(id: string, was: CareWas): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query(
    `update cares set status = $2, answer = $3, answered = $4, skips = $5, ask_after = $6
     where id = $1 and status = 'declined'`,
    [id, was.status, was.answer, was.answered, was.skips, was.ask_after]
  );
  return (r.affectedRows ?? 0) > 0;
}

/** "Not quite": the user's words stand for the care, after the door. Returns a held category. */
export async function sayItBetter(
  id: string,
  words: string,
  now = new Date()
): Promise<{ ok: boolean; held?: string }> {
  const text = words.replace(/\s+/g, ' ').trim().slice(0, 280);
  if (!text) return { ok: false };
  const d = await judge(YOU, { text });
  if (d.action === 'drop') return { ok: false, held: d.category ?? 'custom' };
  const db = (await memory()).db;
  const found = await db.query(`select 1 from cares where id = $1`, [id]);
  if (!found.rows.length) return { ok: false };
  // One record: the words are the user's claim under the care's handle, replacing any before.
  const logged = await logYou('care-words', { care: id, words: text });
  if (!logged.id) return { ok: false, held: logged.withheld[0]?.category ?? 'custom' };
  const was = await wordsClaim(id);
  const claim = {
    subject: 'self' as const,
    text,
    words: text,
    wordsBy: 'you' as const,
    source: 'you' as const,
    force: 'settles' as const,
    bound: 'exact' as const,
    evidence: [logged.id],
    handle: careHandle(id)
  };
  const done = await apply(
    'care-words',
    [was ? { op: 'supersede', target: was.id, claim } : { op: 'add', claim }],
    { now }
  );
  if (!done.added.length) return { ok: false, held: 'custom' };
  const r = await db.query(
    `update cares set status = 'adjusted', your_words = null, words_claim = $3, answered = $2,
       skips = 0, ask_after = null
     where id = $1`,
    [id, now.toISOString(), done.added[0]]
  );
  return { ok: (r.affectedRows ?? 0) > 0 };
}

/**
 * Something the user tells Uuli matters to them, in their words. It is theirs: confirmed. They
 * chose What matters for it, so it is a care; no word of it is read to decide otherwise. A fact or
 * a plan goes through Remember, where they choose a note (docs/decisions/2026-12-09_what-the-ai-does-it-does-with-a-tool.md).
 */
export async function addCare(
  words: string,
  now = new Date()
): Promise<{ ok: boolean; held?: string; care?: Care; told?: string }> {
  const text = words.replace(/\s+/g, ' ').trim().slice(0, 280);
  if (!text) return { ok: false };
  const d = await judge(YOU, { text });
  if (d.action === 'drop') return { ok: false, held: d.category ?? 'custom' };
  const id = `you:${randomUUID()}`;
  const r = await (
    await memory()
  ).db.query<Care>(
    `insert into cares (id, area, statement, your_words, score, status, answer, by, found, updated, answered)
     values ($1, $2, $3, $3, 100, 'confirmed', 'yes', 'you', $4, $4, $4) returning *`,
    [id, areaOf(text), text, now.toISOString()]
  );
  return { ok: true, care: fromRow(r.rows[0]) };
}

/** Takes away a care the user added. One Uuli inferred is declined instead, so it stays away. */
export async function removeCare(id: string): Promise<void> {
  const db = (await memory()).db;
  await endWords(id);
  await db.query(`delete from cares where id = $1 and by = 'you'`, [id]);
  await db.query(`update cares set status = 'declined' where id = $1 and by <> 'you'`, [id]);
}

/** How often Uuli nudges about a care, in days: 0 never, null no rhythm. Theirs once set. */
export async function setRhythm(id: string, every: number | null): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query(`update cares set every_days = $2, rest_until = null where id = $1`, [id, every]);
  return (r.affectedRows ?? 0) > 0;
}

/**
 * They did it: Done on a nudge, or a chat line Uuli noted. Gives when it was last done before,
 * for Undo (`undoDone`), or undefined when no care has this id.
 */
export async function doneCare(id: string, now = new Date()): Promise<string | null | undefined> {
  const r = await (
    await memory()
  ).db.query<{ was: unknown }>(
    `update cares c set last_done = $2, rest_until = null from (select last_done as was from cares
       where id = $1) old where c.id = $1 returning old.was`,
    [id, now.toISOString()]
  );
  return r.rows[0] ? iso(r.rows[0].was) : undefined;
}

/** Undo of Done: the last done goes back to what it was, unless it was done again since. */
export async function undoDone(id: string, done: string, was: string | null): Promise<void> {
  await (
    await memory()
  ).db.query(`update cares set last_done = $3 where id = $1 and last_done = $2`, [id, done, was]);
}

/** Not now: no nudge about it until `until`. */
export async function restCare(id: string, until: Date): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query(`update cares set rest_until = $2 where id = $1`, [id, until.toISOString()]);
  return (r.affectedRows ?? 0) > 0;
}

/** The cares due a nudge now, the longest overdue first. */
export async function dueCares(now = new Date()): Promise<Care[]> {
  const r = await (
    await memory()
  ).db.query<Care>(
    `select * from cares where status in ('confirmed', 'adjusted') and every_days > 0`
  );
  return (await withWords(r.rows))
    .filter((c) => isDue(c, now))
    .sort((a, b) => (dueAt(a)?.getTime() ?? 0) - (dueAt(b)?.getTime() ?? 0));
}
