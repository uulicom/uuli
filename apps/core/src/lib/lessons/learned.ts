// What Uuli learned from something the person just did: said back in one line at the foot of the
// window, with Undo. An action that teaches answers with `learned`; a sent reply teaches in the
// background and only shows under "Learned this week" on What matters.
import { CORRECTION_NOT_SAVED } from '#lib/api.ts';
import { TOLD } from '#lib/cares/told-words.ts';
import { unlearn } from '#lib/lessons/requests.ts';
import { toast } from '#lib/ui/toast.svelte.ts';

/** What an action that teaches answers with. */
export interface Learned {
  id: string;
  text: string;
}

/** "Learned: replies to Marco stay short.": what the window says when an action taught a lesson. */
export function learnedLine(learned: Learned): string {
  const text = learned.text.replace(/\.$/, '');
  return `${TOLD.learned}: ${text[0].toLowerCase()}${text.slice(1)}.`;
}

/**
 * `learnedLine` with Undo. `after` runs once the lesson is taken back. An Undo the core refuses
 * throws, so the toast says "That did not undo." and `after` never runs.
 */
export function sayLearned(learned: Learned, after?: () => void | Promise<void>) {
  toast(learnedLine(learned), async () => {
    if (!(await unlearn(learned.id))) throw new Error('/api/lessons: refused');
    await after?.();
  });
}

/**
 * "This matters more": Uuli may learn what it says about the order, and the item may move up.
 * With no lesson back, the window says it moved only when the core says it did. `after` reads the
 * list again, and again if the lesson is taken back.
 */
export async function mattersMore(id: string, after: () => void | Promise<void>): Promise<void> {
  let learned: Learned | undefined;
  let moved = false;
  try {
    const r = await fetch('/api/keepers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, action: 'matters-more' })
    });
    if (!r.ok) throw new Error(String(r.status));
    const said = (await r.json()) as { learned?: Learned; moved?: boolean };
    learned = said.learned;
    moved = said.moved === true;
  } catch {
    toast(CORRECTION_NOT_SAVED);
    return;
  }
  await after();
  if (learned) sayLearned(learned, after);
  else toast(moved ? 'Noted. Uuli moved it up.' : 'Noted.');
}
