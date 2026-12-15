// The requests a ready reply's buttons make, in plain TypeScript: ready.svelte.ts holds a Svelte
// rune at its top level, which node cannot load, so a test drives these here. Each throws
// `Refused` when the core refuses, so no button reads a refusal as done.
import { send } from '#lib/api.ts';
import type { Learned } from '#lib/lessons/learned.ts';
// A type only: erased at build, so the page loads nothing from the server.
import type { Approve } from '#lib/server/ready/index.ts';
import { runSave } from '#lib/ui/undo.ts';

const reply = (id: string) => `/api/ready/${encodeURIComponent(id)}`;

/** Send: the person's yes to this one reply, with their words. It goes in 10 seconds unless undone. */
export function approve(id: string, text: string, checked: boolean): Promise<Approve> {
  return send<Approve>(reply(id), 'POST', { action: 'send', text, checked });
}

/**
 * Undo during the 10 seconds. Also throws when the core answers that nothing was held (the time
 * ran out), so the card says it did not undo.
 */
export async function undo(id: string): Promise<void> {
  const r = await send<{ ok: boolean }>(reply(id), 'POST', { action: 'undo' });
  if (!r.ok) throw new Error(`${reply(id)}: not undone`);
}

/** Keeps the person's edit of a draft, so it is there when the card opens again. */
export async function saveEdit(id: string, text: string, previous?: string) {
  return send<{ ready: { text: string; checks: string[] } }>(reply(id), 'POST', {
    action: 'edit',
    text,
    previous
  });
}

/** Not now: the reply goes away and the item stays on the list. */
export async function dismiss(id: string): Promise<void> {
  await send(reply(id), 'POST', { action: 'dismiss' });
}

/** They copied it to send themselves, with these words. Answers what Uuli learned from their edit. */
export async function copied(id: string, text: string): Promise<Learned | undefined> {
  return (await send<{ learned?: Learned }>(reply(id), 'POST', { action: 'copied', text })).learned;
}

/**
 * What a refused Copy says. The reply is already on the clipboard, so the words say it was copied
 * and only the note of it failed: "did not save" would read as if nothing was copied.
 */
export const COPIED_NOT_NOTED = 'Copied, but Uuli could not note it. Try again.';

/**
 * Notes a Copy with the core. It never throws: null means the core refused and `fail` was given
 * `COPIED_NOT_NOTED`; a success answers what Uuli learned from the edit, if anything.
 */
export function noteCopied(
  id: string,
  text: string,
  fail: (line: string) => void
): Promise<{ value: Learned | undefined } | null> {
  return runSave(
    () => copied(id, text),
    () => fail(COPIED_NOT_NOTED)
  );
}
