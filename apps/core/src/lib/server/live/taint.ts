// A tainted turn: once a line that is not the user's own has reached their AI, in this turn or
// earlier in this chat, every change it asks waits on a card. Judged from where each line came
// from (a tool's output, a fenced passage, an earlier answer that read one), never from what the
// words say. docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md

/** A line given to the AI, as far as taint looks at it. */
export interface ReadLine {
  cite: string;
  theirs?: readonly unknown[];
  passage?: { mine: boolean };
}

/** The cites of what a tool reads from Uuli's own state, by their prefix: an id format. */
const OWN_STATE = /^(?:rule|change|offer):/;

/** A fenced part counts as someone else's unless it is marked as the user's own words. */
const notYours = (w: unknown) =>
  !(typeof w === 'object' && w !== null && (w as { yours?: unknown }).yours === true);

/**
 * Whether any of these lines holds someone else's words: a line with their words fenced, or a
 * passage not the user's own (a message, a page, a file). Their own rules (`rule:`), an item title
 * they wrote (fenced as `yours`), and Uuli's own lines about a change it made or offered
 * (`change:`, `offer:`) do not count. A list item made from someone else's message does.
 */
export const othersReadIn = (lines: readonly ReadLine[]): boolean =>
  lines.some(
    (l) =>
      !OWN_STATE.test(l.cite) && (!!l.theirs?.some(notYours) || (!!l.passage && !l.passage.mine))
  );

/**
 * What a turn knows of where its context came from: the lines its tools gave, whether the prompt
 * or the chat already held someone else's words when it opened, and its chat with the count of
 * entries seen then (`othersAt`), so output of the user's own AI tools that ran since counts too.
 */
export interface TurnTaint {
  lines: readonly ReadLine[];
  othersBefore?: boolean;
  chat?: string | null;
  othersAt?: number;
}

/** The scope a chat's taint and its tool permits share. */
export const chatScope = (chat: string): string => `chat:${chat}`;

// Per scope, how many times someone else's words entered it while Uuli runs. On globalThis, so a
// code reload in development keeps it.
const entered: Map<string, number> = ((
  globalThis as { uuliOthersEntered?: Map<string, number> }
).uuliOthersEntered ??= new Map());

/** Someone else's words entered this scope now. Gives the new count. */
export function othersEntered(scope: string): number {
  const n = (entered.get(scope) ?? 0) + 1;
  entered.delete(scope);
  entered.set(scope, n);
  // Kept small: the oldest scopes are forgotten first.
  while (entered.size > 2_000) {
    const oldest = entered.keys().next().value;
    if (oldest === undefined) break;
    entered.delete(oldest);
  }
  return n;
}

/** How many times someone else's words entered this scope so far. */
export const othersCount = (scope: string): number => entered.get(scope) ?? 0;

/** Whether a turn is tainted now. No turn (a caller with none): not tainted. */
export function tainted(t: TurnTaint | undefined): boolean {
  if (!t) return false;
  if (t.othersBefore || othersReadIn(t.lines)) return true;
  return !!t.chat && othersCount(chatScope(t.chat)) > (t.othersAt ?? 0);
}
