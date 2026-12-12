// The screen's side of binding a correction by id (docs/decisions/2026-12-07_one-truth-layer.md):
// what a press names, "Not right?" with ticked sentences, the "Still right?" chip, "Did you mean
// X or Y?", Home's clash buttons, and Undo through the truth layer's change. Plain TypeScript, so
// tests drive it with a fetch of their own.

/**
 * What a card names: a claim by id, what a writer formed under a handle (a Mirror insight), a
 * Memory node, or built text such as the headline.
 */
export type TargetQuery =
  { claim: string } | { handle: string } | { node: string } | { rendering: 'reveal:headline' };

/** What "Which part is wrong?" ticks: the claim (or built text) and its sentences, in order. */
export type Target =
  { claim: string; sentences: string[] } | { rendering: string; sentences: string[] };

/** One of Uuli's claims to ask "Still right?" about. */
export interface StillRight {
  claim: string;
  text: string;
}

/** What "Not right?" did, as the core answers it. */
export interface NotRightDone {
  change: number | null;
  kept: string[];
  told: string | null;
  refused: boolean;
  /** Uuli's belief will be written again from the user's words, by their AI. */
  rewriting?: boolean;
  stillRight: StillRight[];
}

type Fetch = typeof fetch;

async function post<T>(body: unknown, f: Fetch = fetch): Promise<T | null> {
  const r = await f('/api/truth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as (T & { ok?: boolean }) | null;
  return j && j.ok !== false ? j : null;
}

/** The claim a card names, with its sentences; null when nothing stands there or the read failed. */
export async function targetOf(q: TargetQuery, f: Fetch = fetch): Promise<Target | null> {
  const params = new URLSearchParams(Object.entries(q) as [string, string][]);
  const r = await f(`/api/truth?${params}`).catch(() => null);
  if (!r?.ok) return null;
  return ((await r.json()) as { target: Target | null }).target;
}

/** "Not right?": `wrong` the sentences ticked (none: all), with what is right if they said. */
export const sayNotRight = (t: Target, wrong: number[], words: string, f?: Fetch) =>
  post<NotRightDone>(
    {
      action: 'not-right',
      ...('claim' in t ? { claim: t.claim } : { rendering: t.rendering }),
      wrong,
      ...(words.trim() ? { words: words.trim() } : {})
    },
    f
  );

/** "Still right?" answered. */
export const sayStillRight = (claim: string, right: boolean, f?: Fetch) =>
  post<{ change: number | null }>({ action: 'still-right', claim, right }, f);

/** "Did you mean X or Y?" answered on a chat line; `ref` null is "Neither". */
export const sayChoice = (line: string, claim: string, ref: string | null, f?: Fetch) =>
  post<{ change: number | null; picked?: string }>({ action: 'choose', line, claim, ref }, f);

/** "I'm not going" on one side of a clash, by the side's ref. */
export const sayNotGoing = (ref: string, f?: Fetch) =>
  post<{ change: number | null }>({ action: 'not-going', ref }, f);

/** "Sorted" on a clash: both sides stand. */
export const saySorted = (a: string, b: string, f?: Fetch) =>
  post<{ change: number | null }>({ action: 'sorted', a, b }, f);

/** Undo on any of them: true when it went back. */
export async function undoTruth(change: number, f?: Fetch): Promise<boolean> {
  return !!(await post<{ change: number }>({ action: 'undo', change }, f));
}

/** One value an open slot could take, as `/api/clashes` and `/api/keepers` send it. */
export interface AskSide {
  value: unknown;
  label: string;
  by: string;
  claim: string | null;
}

/** A slot left open: every side shows and the user picks, or forgets it. */
export interface SlotAsk {
  subject: string;
  slot: string;
  /** Whether it is on, going or done: asked Yes / It moved / Forget it. */
  yesNo: boolean;
  sides: AskSide[];
}

/** An open slot answered with one of its sides' values. */
export const saySlot = (subject: string, slot: string, value: unknown, f?: Fetch) =>
  post<{ change: number | null }>({ action: 'settle-slot', subject, slot, value }, f);

/** "Forget it" on an open question: the item put away, or the event not gone to. */
export const sayForget = (subject: string, f?: Fetch) =>
  post<{ change: number | null }>({ action: 'forget', subject }, f);
