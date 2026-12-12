// The heading of "What this answer changed" (`ChangeCard.svelte`): what is done and what still
// waits, counted, so a card with one change done and one waiting never says nothing changed (a
// blind run, 8 Dec 2026: "Ready for your Apply: nothing on disk has changed yet" over a Done row).
import type { WorkItem } from './work.svelte.ts';

/** A change counts as done once it changed something: a command or check only when it did. */
export const changedSomething = (i: WorkItem): boolean =>
  i.state === 'applied' && (!(i.kind === 'command' || i.kind === 'check') || !!i.changed?.length);

/** The heading for a card's items and the folders it waits for a Yes to. */
export function changeHead(items: readonly WorkItem[], asks: number): string {
  const done = items.filter(changedSomething).length;
  const apply = items.filter((i) => i.state === 'waiting' && !i.folder).length;
  if (!done) {
    if (asks && !apply) return 'Waiting for your Yes: nothing on disk has changed yet';
    if (apply) return 'Ready for your Apply: nothing on disk has changed yet';
    return 'What Uuli changed';
  }
  const waits = [
    apply ? `${apply} waiting for your Apply` : '',
    asks ? `${asks} ${asks === 1 ? 'folder' : 'folders'} waiting for your Yes` : ''
  ].filter(Boolean);
  return waits.length ? `${done} changed, ${waits.join(', ')}` : 'What Uuli changed';
}
