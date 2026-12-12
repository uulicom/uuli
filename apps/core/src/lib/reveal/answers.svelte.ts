// The reveal lines whose question the user answered, read once for See what I know and kept as
// they change, so every view of a line shows the answer under it.
import type { Observation } from '@uuli/contract';

/** An answered line: the told line it became, by its id, and its words. */
export interface LineAnswer {
  id: string;
  words: string;
}

export const answers = $state<{ by: Record<string, LineAnswer> }>({ by: {} });

let loaded: Promise<void> | null = null;

/** Reads what the user answered, once. A failed read leaves the lines as they are. */
export function loadAnswers(): Promise<void> {
  loaded ??= (async () => {
    const r = await fetch('/api/reveal/answer').catch(() => null);
    if (!r?.ok) return;
    const j = (await r.json()) as { answers?: Record<string, LineAnswer> };
    answers.by = { ...(j.answers ?? {}), ...answers.by };
  })();
  return loaded;
}

/**
 * A button pressed or their own words, to a line's question, bound to its claim. False when not
 * saved.
 */
export async function answerLine(
  o: Observation,
  answer: { button: 'yes' | 'no' } | { words: string }
): Promise<boolean> {
  if (!o.claimId) return false;
  const r = await fetch('/api/reveal/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ line: o.claimId, ...answer })
  }).catch(() => null);
  if (!r?.ok) return false;
  const j = (await r.json()) as { ok: boolean; id?: string; words?: string };
  if (!j.ok || !j.id || !j.words) return false;
  answers.by = { ...answers.by, [o.id]: { id: j.id, words: j.words } };
  return true;
}

/** Undo: the answer goes, and the question stands again. False when it did not save. */
export async function unanswerLine(o: Observation): Promise<boolean> {
  const a = answers.by[o.id];
  if (!a) return true;
  const r = await fetch('/api/reveal/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ undo: a.id })
  }).catch(() => null);
  if (!r?.ok) return false;
  const rest = { ...answers.by };
  delete rest[o.id];
  answers.by = rest;
  return true;
}
