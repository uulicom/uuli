// Learn from you (docs/decisions/2026-11-25_uuli-learns-from-you.md). Each
// correction teaches one keyed lesson the user can take back; the same one again strengthens it,
// three alike make a rule. A lesson taken back rests 30 days. Only the user's own actions teach.
import { DAY_MS } from '@uuli/contract';
import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
export { RULE_AT } from './rule.ts';

export type LessonKind = 'voice' | 'close' | 'order' | 'question' | 'reaction';

export interface Lesson {
  id: string;
  kind: LessonKind;
  /** What it is about, so a repeat finds it: "voice:short:marco". */
  key: string;
  /** The line the user reads: "Replies to Marco stay under two lines". */
  text: string;
  /** Why, in words: "You cut the last sentence from 3 drafts to Marco." */
  why: string;
  /** What it changes: a line for drafts, a person or care to check first, a nudge up. */
  effect: {
    voice?: string;
    who?: string;
    kind?: string;
    care?: string;
    boost?: number;
    /** A reaction taken back: the user's own message, so one like it gets no reaction. */
    like?: string;
  };
  /** How many times the user did it. Three or more makes it a rule. */
  count: number;
  status: 'active' | 'undone';
  at: string;
  undone_at: string | null;
}

/** What a screen gets back when an action taught something: the lesson's id (for Undo) and line. */
export interface Learned {
  id: string;
  text: string;
}

const REST_DAYS = 30;

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const fromRow = (r: Lesson): Lesson => ({ ...r, at: iso(r.at)!, undone_at: iso(r.undone_at) });
const idOf = (key: string) => `l:${createHash('sha1').update(key).digest('hex').slice(0, 16)}`;

/** Whether the lesson with this key rests: the user took it back less than 30 days ago. */
async function rests(key: string, now: Date): Promise<boolean> {
  const db = (await memory()).db;
  const had = (await db.query<Lesson>(`select * from lessons where id = $1`, [idOf(key)])).rows[0];
  return (
    had?.status === 'undone' &&
    !!had.undone_at &&
    now.getTime() - new Date(had.undone_at).getTime() < REST_DAYS * DAY_MS
  );
}

/**
 * Learns one thing, or strengthens it when it was learned before. Returns the lesson, or null when
 * the user took it back less than 30 days ago.
 */
export async function learn(
  input: Pick<Lesson, 'kind' | 'key' | 'text' | 'why' | 'effect'>,
  now = new Date()
): Promise<Lesson | null> {
  const db = (await memory()).db;
  const id = idOf(input.key);
  if (await rests(input.key, now)) return null;
  const r = await db.query<Lesson>(
    `insert into lessons (id, kind, key, text, why, effect, count, status, at)
     values ($1, $2, $3, $4, $5, $6::jsonb, 1, 'active', $7)
     on conflict (id) do update set text = excluded.text, why = excluded.why, effect = excluded.effect,
       count = case when lessons.status = 'undone' then 1 else lessons.count + 1 end,
       status = 'active', undone_at = null, at = excluded.at
     returning *`,
    [
      id,
      input.kind,
      input.key,
      input.text,
      input.why,
      JSON.stringify(input.effect),
      now.toISOString()
    ]
  );
  return fromRow(r.rows[0]);
}

/** A lesson's line if learned now, or null when it rests (`learn` would do nothing). */
export async function lessonLine(
  input: Pick<Lesson, 'key' | 'text'> | null,
  now = new Date()
): Promise<string | null> {
  if (!input || (await rests(input.key, now))) return null;
  return input.text;
}

/** "Not right": the lesson stops and is not learned again for 30 days. */
export async function unlearn(id: string, now = new Date()): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query(
    `update lessons set status = 'undone', undone_at = $2 where id = $1 and status = 'active'`,
    [id, now.toISOString()]
  );
  return (r.affectedRows ?? 0) > 0;
}

/** What Uuli learned in the last week, newest first, taken back ones included. */
export async function learnedThisWeek(now = new Date()): Promise<Lesson[]> {
  const r = await (
    await memory()
  ).db.query<Lesson>(`select * from lessons where at > $1 order by at desc limit 50`, [
    new Date(now.getTime() - 7 * DAY_MS).toISOString()
  ]);
  return r.rows.map(fromRow);
}

/**
 * Every lesson in force that `week` leaves out, newest first ("Older, still followed"). Built from
 * the week's own list, so the two never overlap or miss one.
 */
export async function stillFollowed(week: Lesson[]): Promise<Lesson[]> {
  const listed = new Set(week.map((l) => l.id));
  const r = await (
    await memory()
  ).db.query<Lesson>(`select * from lessons where status = 'active' order by at desc`);
  return r.rows.filter((l) => !listed.has(l.id)).map(fromRow);
}

/**
 * The reactions the user took back that are still in force, each with the message it was on
 * (`effect.like`): a message like one of these gets no reaction.
 */
export async function reactionLessons(): Promise<Lesson[]> {
  const r = await (
    await memory()
  ).db.query<Lesson>(
    `select * from lessons where kind = 'reaction' and status = 'active' order by at desc limit 100`
  );
  return r.rows.map(fromRow);
}

const first = (name: string | null) => (name ?? '').trim().split(/\s+/)[0] || 'them';
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40);
const sentences = (t: string) =>
  t
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * What the user's edit of a draft teaches, if anything: a sign-off or last line they cut, a
 * greeting they cut, or a reply made much shorter. One lesson per edit, the clearest first.
 */
export function editLesson(
  draft: string,
  sent: string,
  who: string | null
): Pick<Lesson, 'kind' | 'key' | 'text' | 'why' | 'effect'> | null {
  const d = draft.trim();
  const s = sent.trim();
  if (!d || !s || d === s) return null;
  const name = first(who);
  const ds = sentences(d);
  const ss = sentences(s);
  const last = ds[ds.length - 1];
  if (ds.length > 1 && last && !s.includes(last) && last.length <= 40)
    return {
      kind: 'voice',
      key: `voice:cut:${slug(last)}`,
      text: `"${last}" is not how you sign off`,
      why: `You cut it from a draft${who ? ` to ${name}` : ''}.`,
      effect: { voice: `Never end with "${last}".` }
    };
  const greet = /^(hi|hey|hello|dear|good (morning|afternoon|evening))\b[^.!?\n]*[,!.]?\s*/i;
  if (greet.test(d) && !greet.test(s))
    return {
      kind: 'voice',
      key: `voice:no-greeting:${slug(name)}`,
      text: `No greeting in replies to ${name}`,
      why: `You took the greeting out of a draft to ${name}.`,
      effect: { voice: `Replies to ${name}: no greeting.`, who: who ?? undefined }
    };
  if (s.length < d.length * 0.6 && ss.length < ds.length)
    return {
      kind: 'voice',
      key: `voice:short:${slug(name)}`,
      text: `Replies to ${name} stay short`,
      why: `You cut a draft to ${name} from ${ds.length} sentences to ${ss.length}.`,
      effect: {
        voice: `Replies to ${name}: as short as possible, ${Math.max(1, ss.length)} sentence${ss.length === 1 ? '' : 's'}.`,
        who: who ?? undefined
      }
    };
  return null;
}

/** What undoing a close by the user's AI teaches: ask before closing this kind from this person. */
export function closeLesson(
  who: string | null,
  kind: string
): Pick<Lesson, 'kind' | 'key' | 'text' | 'why' | 'effect'> {
  const what =
    kind === 'support' ? 'problem reports' : kind === 'promise' ? 'promises' : `${kind}s`;
  const from = who ? ` from ${first(who)}` : '';
  return {
    kind: 'close',
    key: `close:${slug(who ?? 'anyone')}:${kind}`,
    text: `Your AI checks with you before closing ${what}${from}`,
    why: `You undid a close your AI made.`,
    effect: { ...(who ? { who } : {}), kind }
  };
}

/** What "This matters more" teaches: the item's person or strongest care ranks higher. */
export function orderLesson(
  who: string | null,
  care: { id: string; label: string } | null
): Pick<Lesson, 'kind' | 'key' | 'text' | 'why' | 'effect'> | null {
  if (care)
    return {
      kind: 'order',
      key: `order:care:${care.id}`,
      text: `${care.label} ranks higher`,
      why: 'You said something about it matters more.',
      effect: { care: care.id, boost: 0.15 }
    };
  if (who)
    return {
      kind: 'order',
      key: `order:who:${slug(who)}`,
      text: `Things from ${first(who)} rank higher`,
      why: `You said something from ${first(who)} matters more.`,
      effect: { who, boost: 0.15 }
    };
  return null;
}
