// What each list item is about, from its fields alone: the job is its title, the files whose names
// share a word with it (a shortlist the user's AI replaces), and its deadline is firm only when an
// event on the calendar sits at its due time. How firm a deadline someone said is, and what the item
// truly needs, are the user's AI's to read (`ai.ts`), only with AI sorting on; otherwise left blank,
// never guessed from their words. Pure functions, each tested on its own. The cares an item touches
// are `touches` in picture/effects.ts.
import type { Day } from '@uuli/contract';

/** One thing an item needs: found (a file, an event) or still missing. */
export interface Need {
  what: string;
  /** A file or event Uuli found for it. */
  found?: { kind: 'file' | 'event'; label: string; path?: string; at?: string };
  /** Where it might be, when it is missing. */
  hint?: string;
}

/** Uuli's read of one item. Fields its fields cannot tell are left out. */
export interface ItemRead {
  /** The real job, in a few words. */
  job: string;
  /** What done looks like. */
  done_when?: string;
  needs: Need[];
  /** How firm its deadline is; null with no due, or when nothing says. */
  deadline: { firm: boolean; why: string } | null;
  /** How much is riding on it. */
  stakes?: 'high' | 'medium' | 'low';
  /** About how long it takes, in minutes. */
  minutes?: number;
  /** Uuli's confidence in the read, 0 to 100. */
  score: number;
  by: 'rules' | 'ai';
  at: string;
}

/** What an item's read is made from. */
export interface ReadItem {
  kind: string;
  title: string;
  detail: string | null;
  who: string | null;
  /** A time it is due at, or null. Never set with `due_day`. */
  due: string | null;
  /** The day an all-day item is due on, or null. */
  due_day: Day | null;
  due_text: string | null;
}

export interface FileSignal {
  name: string;
  path?: string;
  at?: string;
}
export interface EventSignal {
  title: string;
  at: string;
}

const STOP = new Set(
  'about after again also back been before being both bring call came come could does done each even every from have here into just know like look make more most much must need only other over please really said send same should since some such sure take than that thanks thank their them then there these they thing this those through today tomorrow very want were what when where which while will with would your yours you'.split(
    ' '
  )
);

/** The words an item is about: four letters or more, not filler. */
export function subjectWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w))
    )
  ];
}

/**
 * Words too common in file names to tie a file to an item alone: "results" in a surgery message
 * is not "Club match results October.pdf". They still count beside a word that is not.
 */
const PLAIN_IN_NAMES = new Set(
  'results result notes note list lists match draft drafts template update updates checklist file files document documents report reports plan plans form forms copy final version photo photos image images scan letter letters date time week month year review meeting talk call book order receipt invoice january february march april june july august september october november december monday tuesday wednesday thursday friday saturday sunday'.split(
    ' '
  )
);

/**
 * The shortlist of files for an item: names that share a subject word as a whole word, most shared
 * first, at most three. A file that shares only plain words (`PLAIN_IN_NAMES`) is left off. The
 * AI's read, with AI sorting on, replaces it.
 */
export function filesFor(words: string[], files: FileSignal[]): FileSignal[] {
  if (!words.length) return [];
  return files
    .map((f) => {
      const name = new Set(subjectWords(f.name.replace(/\.[a-z0-9]{1,5}$/i, '')));
      const shared = words.filter((w) => name.has(w));
      return { f, n: shared.some((w) => !PLAIN_IN_NAMES.has(w)) ? shared.length : 0 };
    })
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || (b.f.at ?? '').localeCompare(a.f.at ?? ''))
    .slice(0, 3)
    .map((x) => x.f);
}

/**
 * Firm when an event on the calendar sits within two hours of a due time; null otherwise, since
 * how firm a deadline someone said is is read only by the user's AI.
 */
export function deadlineOf(
  k: Pick<ReadItem, 'due' | 'due_day'>,
  events: EventSignal[]
): ItemRead['deadline'] {
  if (!k.due) return null;
  const due = new Date(k.due).getTime();
  const near = events.find((e) => Math.abs(new Date(e.at).getTime() - due) <= 2 * 3_600_000);
  return near ? { firm: true, why: `${near.title} is on your calendar then` } : null;
}

/**
 * The read an item's fields give: the job is its title, the files whose names it shares (the
 * shortlist, which the AI's read replaces), and a deadline firm only by the calendar.
 */
export function readByRules(
  k: ReadItem,
  ctx: { files: FileSignal[]; events: EventSignal[] },
  now = new Date()
): ItemRead {
  const found = filesFor(subjectWords(`${k.title} ${k.detail ?? ''}`), ctx.files);
  return {
    job: k.title,
    needs: found.map((f) => ({
      what: f.name,
      found: {
        kind: 'file' as const,
        label: f.name,
        ...(f.path ? { path: f.path } : {}),
        ...(f.at ? { at: f.at } : {})
      }
    })),
    deadline: deadlineOf(k, ctx.events),
    score: found.length ? 55 : 45,
    by: 'rules',
    at: now.toISOString()
  };
}
