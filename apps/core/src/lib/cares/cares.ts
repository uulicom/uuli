// What matters to you, on the page's side: the shape `/api/cares` answers with, the calls that
// change a care, and the words each answer is given. Home's questions and the What matters
// screen both use these, so an answer reads and undoes the same way in both places.
import { api, CORRECTION_NOT_SAVED } from '#lib/api.ts';
import { heldLine } from '#lib/keepers/remember.ts';
import { sayLearned, type Learned } from '#lib/lessons/learned.ts';
import { toast } from '#lib/ui/toast.svelte.ts';

export type Area = 'people' | 'work' | 'joys' | 'time' | 'standards' | 'limits';
export type Level = 'sure' | 'asking' | 'watching';

/** One care, as `lib/server/cares/store.ts` keeps it. */
export interface Care {
  id: string;
  area: Area;
  statement: string;
  question: string | null;
  who: string | null;
  evidence: string[];
  /** Uuli's own confidence, 0 to 100. */
  score: number;
  status: 'inferred' | 'confirmed' | 'adjusted' | 'declined';
  answer: 'yes' | 'most' | null;
  your_words: string | null;
  skips: number;
  /** Who formed it: the rules, the AI, their own words, or their answers to Uuli's questions. */
  by: 'rules' | 'ai' | 'you' | 'questions';
  /** Days between nudges: 0 never, null or missing no rhythm. */
  every_days?: number | null;
}
/** A care on What matters: where Uuli stands, and when it was last done and is due, in words. */
export type LeveledCare = Care & { level: Level; when?: string };
/** A care due a nudge, with its line ("Last time: 9 days ago."). */
export type DueCare = Care & { line: string };

/** The rhythms the person can pick, as the server's `RHYTHMS`, each with its words. */
export const RHYTHMS: { every: number; name: string }[] = [
  { every: 3, name: 'Every few days' },
  { every: 7, name: 'Every week' },
  { every: 14, name: 'Every two weeks' },
  { every: 30, name: 'Every month' },
  { every: 0, name: 'Never' }
];

/** The parts of a good day, in the order the screen shows them, each with its plain name. */
export const AREAS: { id: Area; name: string }[] = [
  { id: 'people', name: 'Closer people' },
  { id: 'work', name: 'Easier work' },
  { id: 'joys', name: 'More of what you love' },
  { id: 'time', name: 'Your time' },
  { id: 'standards', name: 'How you work' },
  { id: 'limits', name: 'Never without asking' }
];

/** The care in the person's terms: their own words when they gave them (the server's `sayCare`). */
export function sayCare(c: Pick<Care, 'statement' | 'your_words' | 'answer'>): string {
  if (c.your_words) return c.your_words;
  return c.answer === 'most' ? `${c.statement}, most days` : c.statement;
}

async function post<T>(body: unknown): Promise<T | null> {
  try {
    const r = await fetch('/api/cares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * A call an Undo makes. Throws when the core refuses it or fails to answer, so the toast's Undo
 * says "That did not undo." instead of nothing.
 */
async function postOrThrow(body: unknown): Promise<void> {
  const r = await post<{ ok: boolean }>(body);
  if (!r?.ok) throw new Error('/api/cares: refused');
}

/** Every care with where Uuli stands on it, and the questions to ask now. */
export async function loadCares(): Promise<{ cares: LeveledCare[]; questions: Care[] } | null> {
  try {
    const r = await fetch('/api/cares');
    return r.ok ? ((await r.json()) as { cares: LeveledCare[]; questions: Care[] }) : null;
  } catch {
    return null;
  }
}

/** Only the questions to ask now, for Home. */
export async function loadQuestions(): Promise<Care[]> {
  try {
    const r = await fetch('/api/cares?questions=1&limit=3');
    return r.ok ? ((await r.json()) as { questions: Care[] }).questions : [];
  } catch {
    return [];
  }
}

/**
 * Puts a care back the way it was before an answer: Uuli's guess again, then the person's
 * earlier yes or words on top when it had them. One they added themselves is added again.
 */
async function restore(was: Care): Promise<void> {
  if (was.by === 'you') {
    await postOrThrow({ id: was.id, remove: true });
    await postOrThrow({ add: sayCare(was) });
    return;
  }
  await postOrThrow({ id: was.id, answer: 'reopen' });
  if (was.status === 'adjusted' && was.your_words)
    await postOrThrow({ id: was.id, words: was.your_words });
  else if (was.status === 'confirmed')
    await postOrThrow({ id: was.id, answer: was.answer ?? 'yes' });
}

/**
 * A one-tap answer. Says what happened at the foot of the window, with Undo. `after` runs once
 * the answer is saved and again after an Undo, so the screen can read the cares again.
 */
export async function answerCare(
  c: Care,
  answer: 'yes' | 'most' | 'no' | 'skip',
  after: () => void | Promise<void>
): Promise<boolean> {
  const r = await post<{ ok: boolean; learned?: Learned }>({ id: c.id, answer });
  if (!r?.ok) {
    toast(CORRECTION_NOT_SAVED);
    return false;
  }
  await after();
  // A second skip rests the question for a month: Uuli says that as something it learned.
  if (r.learned) {
    sayLearned(r.learned, after);
    return true;
  }
  const said =
    answer === 'no'
      ? "Removed. Uuli won't bring it up again."
      : answer === 'skip'
        ? `Skipped. Uuli will ask again ${c.skips >= 1 ? 'in a month' : 'tomorrow'}.`
        : 'Got it. Uuli will go by this.';
  toast(said, async () => {
    await restore(c);
    await after();
  });
  return true;
}

/**
 * "Not quite": the care in the person's own words. Gives the line to show when the words were
 * not kept (a rule of theirs held them, or the save failed), or null when they were.
 */
export async function rewordCare(
  c: Care,
  words: string,
  after: () => void | Promise<void>
): Promise<string | null> {
  const r = await post<{ ok: boolean; held?: string }>({ id: c.id, words });
  if (r?.held) return heldLine(r.held);
  if (!r?.ok) return CORRECTION_NOT_SAVED;
  await after();
  toast('Saved in your words.', async () => {
    await restore(c);
    await after();
  });
  return null;
}

/** Takes a care away for good, with Undo. */
export async function removeCare(c: Care, after: () => void | Promise<void>): Promise<void> {
  const r = await post<{ ok: boolean }>({ id: c.id, remove: true });
  if (!r?.ok) {
    toast(CORRECTION_NOT_SAVED);
    return;
  }
  await after();
  toast("Removed. Uuli won't bring it up again.", async () => {
    // One they added is gone, so Undo adds it again; one Uuli found comes back as it was.
    if (c.by === 'you') await postOrThrow({ add: sayCare(c) });
    else await restore(c);
    await after();
  });
}

/**
 * Something the person tells Uuli matters to them. Gives the new care, or the line to show when
 * it was not kept.
 */
export async function addCare(
  text: string,
  after: () => void | Promise<void>
): Promise<{ care: Care } | { told: string } | { message: string }> {
  const r = await post<{ ok: boolean; held?: string; care?: Care; told?: string }>({ add: text });
  if (r?.held) return { message: heldLine(r.held) };
  // A fact or a correction is kept as something they told Uuli, with no nudge.
  if (r?.ok && r.told) {
    const told = r.told;
    await after();
    toast('Uuli will remember this. It is under What you told Uuli.', async () => {
      const gone = await api.removeTold([told]);
      if (!gone.ok) throw new Error('/api/learned: nothing was removed');
      await after();
    });
    return { told };
  }
  if (!r?.ok || !r.care) return { message: CORRECTION_NOT_SAVED };
  const care = r.care;
  await after();
  toast('Added. Uuli will go by this.', async () => {
    await postOrThrow({ id: care.id, remove: true });
    await after();
  });
  return { care };
}

/** The cares due a nudge now, for Home. */
export async function loadDue(): Promise<DueCare[]> {
  try {
    const r = await fetch('/api/cares?due=1');
    return r.ok ? ((await r.json()) as { due: DueCare[] }).due : [];
  } catch {
    return [];
  }
}

/** How often Uuli nudges about a care. */
export async function setRhythm(
  c: Care,
  every: number,
  after: () => void | Promise<void>
): Promise<void> {
  const r = await post<{ ok: boolean }>({ id: c.id, every });
  if (!r?.ok) {
    toast(CORRECTION_NOT_SAVED);
    return;
  }
  await after();
  toast(
    every
      ? `Uuli will nudge you ${RHYTHMS.find((x) => x.every === every)?.name.toLowerCase()}.`
      : 'No nudges for this.',
    async () => {
      await postOrThrow({ id: c.id, every: c.every_days ?? null });
      await after();
    }
  );
}

/** Done: Uuli notes it was done now and nudges again after its rhythm. With Undo. */
export async function doneCare(c: Care, after: () => void | Promise<void>): Promise<void> {
  const r = await post<{ ok: boolean; done: string; was: string | null }>({ id: c.id, done: true });
  if (!r?.ok) {
    toast(CORRECTION_NOT_SAVED);
    return;
  }
  await after();
  toast('Done. Uuli will nudge you again later.', async () => {
    await postOrThrow({ id: c.id, undone: { done: r.done, was: r.was } });
    await after();
  });
}

/** Not now: no nudge about it until tomorrow. */
export async function laterCare(c: Care, after: () => void | Promise<void>): Promise<void> {
  const r = await post<{ ok: boolean }>({ id: c.id, later: true });
  if (!r?.ok) {
    toast(CORRECTION_NOT_SAVED);
    return;
  }
  await after();
  toast('Uuli will ask again tomorrow.');
}
