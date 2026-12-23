// What your AI hears about you, on the page's side: the summary who_am_i sends, read from
// `/api/person-model`, and That's wrong on one of its lines, with Undo. Plain TypeScript, so a test
// can drive it without rendering the section.
import { send } from '#lib/api.ts';
import type { WrongUndo } from '#lib/server/corrections.ts';
import type { ModelRef, PersonModelView } from '#lib/server/person-model.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import { runSave } from '#lib/ui/undo.ts';

export type { PersonModelView };

const PATH = '/api/person-model';

/** The section's words, in one place. */
export const HEARS = {
  heading: 'What your AI hears about you',
  about:
    "When your AI asks Uuli who you are, this is what it gets. You can switch people’s names to roles or contact numbers in Settings. That's wrong takes a line out.",
  /** Before the first reveal who_am_i says only that Uuli has not met them. */
  unmet: 'Uuli has not met you yet, so your AI hears only that.',
  empty: 'Uuli has nothing to tell your AI about you yet.',
  /** Under the list when the rules kept something back, by no category or count. */
  held: 'Your rules held some things back, so your AI does not hear them.',
  /** Under an invite's title: the words are someone else's, so they carry no That's wrong. */
  theirs: "Someone else's words, from an invite.",
  wrong: "That's wrong",
  wrongTitle: 'Take this line out of what your AI hears'
} as const;

/** What the toast says once a line is out. */
export const TAKEN_OUT = "Taken out. Your AI won't hear it from Uuli.";

/** One line as the section shows it: `wrong` is what That's wrong sends, null where it has none. */
export interface HeardRow {
  text: string;
  theirs: boolean;
  wrong: ModelRef | null;
}

/** What the section shows: the summary, or why there is none. */
export type Heard =
  | { shows: 'failed' }
  | { shows: 'counts' }
  | { shows: 'unmet' }
  | {
      shows: 'summary';
      parts: { heading: string; rows: HeardRow[] }[];
      left: string[];
      held: boolean;
    };

/** A heading the AI reads ("Their list", "What matters to them") as the user reads it. */
export function yourHeading(heading: string): string {
  return heading
    .replace(/\bTheir\b/g, 'Your')
    .replace(/\btheir\b/g, 'your')
    .replace(/\bthem\b/g, 'you')
    .replace(/\bthey\b/g, 'you');
}

/** A line with each "contact 5" the AI hears as the name it stands for, where Uuli has it. */
export function withNames(text: string, names: Record<string, string>): string {
  return text.replace(/\bcontact (\d+)\b/g, (label) => names[label] ?? label);
}

const LEFT = /^(.+?): (\d+) of (\d+)(?: items)? sent \((no room|not asked about)\)/;
const UNREAD = /^(.+?) could not be read just now$/;

/** What the answer left out, as the user reads it: "Your list: 2 of 5 fit; the rest did not." */
export function leftLine(line: string): string {
  const unread = UNREAD.exec(line);
  if (unread) return `${yourHeading(unread[1])} could not be read just now.`;
  const m = LEFT.exec(line);
  if (!m) return line;
  const [, heading, sent, of, why] = m;
  const part = yourHeading(heading);
  if (why === 'not asked about') return `${part}: left out, since your AI did not ask about it.`;
  return Number(sent) === 0
    ? `${part}: none of its ${of} lines fit this time, so your AI does not hear them.`
    : `${part}: ${sent} of ${of} lines fit; your AI does not hear the rest.`;
}

/**
 * The summary as the section shows it (null: it could not be read), in the user's words: headings
 * about "you", each contact by name. Only a line with a ref carries That's wrong, never someone
 * else's words, and its ref is the line as the AI hears it.
 */
export function heardOf(view: PersonModelView | null, names: Record<string, string> = {}): Heard {
  if (!view) return { shows: 'failed' };
  if (view.countsOnly) return { shows: 'counts' };
  if (!view.met) return { shows: 'unmet' };
  return {
    shows: 'summary',
    parts: view.parts.map((p) => ({
      heading: yourHeading(p.heading),
      rows: p.lines.map((l) => ({
        text: withNames(l.text.replace(/\bon their list\b/g, 'on your list'), names),
        theirs: l.theirs === true,
        wrong: l.theirs ? null : l.ref
      }))
    })),
    left: view.left.map(leftLine),
    held: view.held
  };
}

/** Who each contact the AI hears stands for, or none when it could not be read. */
export async function contactNames(): Promise<Record<string, string>> {
  try {
    const r = await fetch('/api/contact-names');
    return r.ok ? ((await r.json()) as { names: Record<string, string> }).names : {};
  } catch {
    return {};
  }
}

/** The summary as who_am_i would send it now, or null when it could not be read. */
export async function personModel(): Promise<PersonModelView | null> {
  try {
    const r = await fetch(PATH);
    return r.ok ? ((await r.json()) as PersonModelView) : null;
  } catch {
    return null;
  }
}

/**
 * That's wrong on one line, with Undo on the toast. `after` runs after the save and after an Undo.
 * A refused press answers false; a refused Undo throws, so the toast says it did not undo.
 */
export async function sayWrong(ref: ModelRef, after: () => void | Promise<void>): Promise<boolean> {
  const saved = await runSave(
    () => send<{ ok: true; undo: WrongUndo }>(PATH, 'POST', { wrong: ref }),
    toast
  );
  if (!saved) return false;
  const { undo } = saved.value;
  await after();
  toast(TAKEN_OUT, async () => {
    await send(PATH, 'POST', { undo });
    await after();
  });
  return true;
}
