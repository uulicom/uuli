// Getting to know you (docs/decisions/2026-11-25_getting-to-know-you.md). One-tap questions;
// answers stay on the Mac (`answers`). They form "How Uuli will work with you": plain preferences
// kept as cares, so they reach drafts, the order and chats as guarded lines. No trait score or type
// is ever shown or sent.
import { DAY_MS } from '@uuli/contract';
import { decideText, rulesFor } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import type { Area } from '../cares/infer.ts';
import { ITEM, ITEMS, ORDER, type Item, type Trait } from './items.ts';

/** The most questions asked during the first run's scan. */
export const RUN_LIMIT = 20;
/** A skipped question is asked again after this many days. */
const SKIP_DAYS = 30;

export interface Answer {
  item: string;
  value: number | null;
  at: string;
}

/** A question as the screen shows it. */
export interface Question {
  id: string;
  text: string;
  /** The two ends of the five-dot row. */
  ends: [string, string];
}

const toQuestion = (i: Item): Question => ({
  id: i.id,
  text: i.text,
  ends: ['Not like me', 'Very like me']
});

export async function answers(): Promise<Answer[]> {
  const r = await (
    await memory()
  ).db.query<{ item: string; value: number | null; at: Date }>(
    `select item, value, at from answers`
  );
  return r.rows.map((a) => ({ item: a.item, value: a.value, at: new Date(a.at).toISOString() }));
}

/** Whether the user's rules allow a question; one they would keep out is never asked. */
async function allowed(): Promise<(i: Item) => boolean> {
  const rules = rulesFor('scan', await (await memory()).guardrails());
  return (i) => decideText({ text: i.text, handles: [] }, rules).action === 'keep';
}

/** The next question to ask, or null when there is none to ask now. */
export async function nextQuestion(
  now = new Date(),
  opts: { during?: 'run' } = {}
): Promise<{ question: Question | null; answered: number; asked: number }> {
  const all = await answers();
  const done = new Map(all.map((a) => [a.item, a]));
  const answered = all.filter((a) => a.value !== null).length;
  const ok = await allowed();
  const asked = all.length;
  if (opts.during === 'run' && asked >= RUN_LIMIT) return { question: null, answered, asked };
  const next = ORDER.map((id) => ITEM.get(id)!).find((i) => {
    if (!ok(i)) return false;
    const a = done.get(i.id);
    if (!a) return true;
    return a.value === null && now.getTime() - new Date(a.at).getTime() > SKIP_DAYS * DAY_MS;
  });
  return { question: next ? toQuestion(next) : null, answered, asked };
}

/**
 * Keeps one answer (1 to 5) or a skip (null), then works out "How Uuli will work with you" again.
 * Returns the preference line this answer formed or changed, if any, for the screen to say.
 */
export async function answer(
  id: string,
  value: number | null,
  now = new Date()
): Promise<{ ok: boolean; formed?: string }> {
  if (!ITEM.has(id)) return { ok: false };
  if (value !== null && !(Number.isInteger(value) && value >= 1 && value <= 5))
    return { ok: false };
  const mem = await memory();
  await mem.db.query(
    `insert into answers (item, value, at) values ($1, $2, $3)
     on conflict (item) do update set value = excluded.value, at = excluded.at`,
    [id, value, now.toISOString()]
  );
  const before = new Set((await preferenceRows()).map((c) => c.statement));
  const prefs = preferences(await answers());
  await savePreferences(prefs, now);
  const formed = prefs.find((p) => !before.has(p.statement) && p.from.includes(id));
  return { ok: true, ...(formed ? { formed: formed.statement } : {}) };
}

/** A trait's score from 0 to 100 and how many answers it rests on. Never shown. */
export function traitScores(list: Answer[]): Record<Trait, { score: number; n: number }> {
  const out = {} as Record<Trait, { score: number; n: number }>;
  for (const trait of ['outgoing', 'warm', 'organised', 'curious'] as Trait[]) {
    const got = list.flatMap((a) => {
      const i = ITEM.get(a.item);
      if (!i || i.kind !== 'trait' || i.about !== trait || a.value === null) return [];
      return [i.key === 1 ? a.value : 6 - a.value];
    });
    const mean = got.length ? got.reduce((x, y) => x + y, 0) / got.length : 3;
    out[trait] = { score: Math.round(((mean - 1) / 4) * 100), n: got.length };
  }
  return out;
}

/** One preference: the line the user reads, where it belongs, and the answers it rests on. */
export interface Preference {
  id: string;
  area: Area;
  statement: string;
  from: string[];
  /** Uuli's confidence, 0 to 100. */
  score: number;
}

/**
 * One preference line: the user's side, and what Uuli does about it only where code does it
 * (`drafts`: through the AI's drafts and chats; `always`: for everyone). Each Uuli half has a test
 * row that fails without the code.
 */
export interface PreferenceLine {
  you: string;
  uuli?: { text: string; true: 'drafts' | 'always' };
}

const sayLine = (l: PreferenceLine) => (l.uuli ? `${l.you} ${l.uuli.text}` : l.you);

/** What each trait means for how Uuli works, at either end. The middle says nothing. */
export const TRAIT_LINES: Record<Trait, { high: PreferenceLine; low: PreferenceLine; area: Area }> =
  {
    organised: {
      high: { you: 'You like things in order.' },
      low: { you: 'You keep things loose.' },
      area: 'standards'
    },
    outgoing: {
      high: { you: 'You enjoy people.' },
      low: { you: 'You like quiet time.' },
      area: 'people'
    },
    warm: {
      high: {
        you: 'You care how people feel.',
        uuli: { text: 'Uuli drafts replies with warmth.', true: 'drafts' }
      },
      low: {
        you: "You're direct.",
        uuli: { text: 'Uuli keeps replies to the point.', true: 'drafts' }
      },
      area: 'people'
    },
    curious: {
      high: { you: 'You love new ideas.' },
      low: { you: 'You like the tried and tested.' },
      area: 'joys'
    }
  };

/** What each value means for how Uuli works, when it matters a lot to the user. */
export const VALUE_LINES: Record<string, { line: PreferenceLine; area: Area }> = {
  'self-direction': {
    line: {
      you: 'Doing things your own way matters to you.',
      uuli: { text: 'Uuli suggests, never insists.', true: 'always' }
    },
    area: 'standards'
  },
  stimulation: { line: { you: 'You like new experiences.' }, area: 'joys' },
  hedonism: { line: { you: 'Enjoying life matters to you.' }, area: 'joys' },
  achievement: { line: { you: 'Doing things well matters to you.' }, area: 'work' },
  power: { line: { you: 'Having a say matters to you.' }, area: 'work' },
  security: {
    line: {
      you: 'Stability matters to you.',
      uuli: { text: 'Uuli warns you early when something slips.', true: 'always' }
    },
    area: 'standards'
  },
  conformity: { line: { you: 'Doing things properly matters to you.' }, area: 'standards' },
  tradition: { line: { you: 'The ways you grew up with matter to you.' }, area: 'people' },
  benevolence: { line: { you: 'Your people come first.' }, area: 'people' },
  universalism: {
    line: {
      you: 'Fairness and the wider world matter to you.',
      uuli: { text: 'Uuli keeps that in mind in drafts.', true: 'drafts' }
    },
    area: 'standards'
  }
};

/** What each working-style answer means, agreed with or not. */
export const STYLE_LINES: Record<string, { yes: PreferenceLine; no: PreferenceLine; area: Area }> =
  {
    autonomy: {
      yes: { you: "You'd like small things handled without asking." },
      // No promise to ask first: Uuli clears untouched catch-up asks and past plans on its own.
      no: { you: 'You want to be asked first, however small the thing.' },
      area: 'limits'
    },
    hold: {
      yes: { you: "When you're deep in work, you'd rather messages wait." },
      no: { you: 'You like messages as they come, even when you are busy.' },
      area: 'time'
    },
    short: {
      yes: {
        you: 'You like short replies.',
        uuli: { text: 'Uuli keeps replies short and to the point.', true: 'drafts' }
      },
      no: {
        you: 'You like replies with some warmth.',
        uuli: { text: 'Uuli writes replies with a little more warmth and detail.', true: 'drafts' }
      },
      area: 'standards'
    },
    morning: {
      yes: { you: "You're at your best early." },
      no: { you: 'You warm up later.' },
      area: 'time'
    },
    plan: {
      yes: { you: 'You like a plan.' },
      no: { you: 'You take the day as it comes.' },
      area: 'time'
    }
  };

/** "How Uuli will work with you", from the answers. Pure, so it is tested on its own. */
export function preferences(list: Answer[]): Preference[] {
  const out: Preference[] = [];
  const scores = traitScores(list);
  for (const [trait, { score, n }] of Object.entries(scores) as [
    Trait,
    { score: number; n: number }
  ][]) {
    // Two answers or more, and clearly at one end: the middle says nothing.
    if (n < 2 || (score > 35 && score < 65)) continue;
    const lines = TRAIT_LINES[trait];
    const from = list
      .filter((a) => ITEM.get(a.item)?.about === trait && a.value !== null)
      .map((a) => a.item);
    out.push({
      id: `you-said:trait:${trait}`,
      area: lines.area,
      statement: sayLine(score >= 65 ? lines.high : lines.low),
      from,
      score: Math.min(95, 80 + n * 4)
    });
  }
  for (const a of list) {
    const i = ITEM.get(a.item);
    if (!i || a.value === null) continue;
    if (i.kind === 'value' && a.value === 5) {
      const l = VALUE_LINES[i.about];
      out.push({
        id: `you-said:value:${i.about}`,
        area: l.area,
        statement: sayLine(l.line),
        from: [i.id],
        score: 88
      });
    }
    if (i.kind === 'style' && a.value !== 3) {
      const l = STYLE_LINES[i.about];
      out.push({
        id: `you-said:style:${i.about}`,
        area: l.area,
        statement: sayLine(a.value >= 4 ? l.yes : l.no),
        from: [i.id],
        score: a.value === 5 || a.value === 1 ? 92 : 86
      });
    }
  }
  return out;
}

/** The preferences kept now, as cares. */
async function preferenceRows(): Promise<{ id: string; statement: string }[]> {
  const r = await (
    await memory()
  ).db.query<{ id: string; statement: string }>(
    `select id, statement from cares where by = 'questions'`
  );
  return r.rows;
}

/**
 * Keeps the preferences as cares. A line the user confirmed, reworded or declined keeps their side;
 * one the answers no longer support goes unless the user answered it.
 */
export async function savePreferences(prefs: Preference[], now: Date): Promise<void> {
  const db = (await memory()).db;
  await db.transaction(async (tx) => {
    for (const p of prefs)
      await tx.query(
        `insert into cares (id, area, statement, question, evidence, score, by, found, updated)
         values ($1, $2, $3, null, $4::jsonb, $5, 'questions', $6, $6)
         on conflict (id) do update set
           statement = case when cares.status = 'inferred' then excluded.statement else cares.statement end,
           area = excluded.area, evidence = excluded.evidence, score = excluded.score, updated = excluded.updated`,
        [
          p.id,
          p.area,
          p.statement,
          JSON.stringify(['From your answers.']),
          p.score,
          now.toISOString()
        ]
      );
    await tx.query(
      `delete from cares where by = 'questions' and status = 'inferred' and not (id = any($1))`,
      [prefs.map((p) => p.id)]
    );
  });
}

/** "How Uuli will work with you": the preferences as they stand, for the end of the first run. */
export async function howUuliWorks(): Promise<{ id: string; area: Area; statement: string }[]> {
  const r = await (
    await memory()
  ).db.query<{ id: string; area: Area; statement: string; your_words: string | null }>(
    `select id, area, statement, your_words from cares where by = 'questions' and status <> 'declined'
     order by area, score desc`
  );
  return r.rows.map((c) => ({ id: c.id, area: c.area, statement: c.your_words ?? c.statement }));
}

/** Retake: every answer and every preference from them goes. */
export async function forgetAnswers(): Promise<void> {
  const db = (await memory()).db;
  await db.query(`delete from answers`);
  await db.query(`delete from cares where by = 'questions'`);
}

/** For tests: every item. */
export { ITEMS };
