// The guard rules app time uses, built as the watcher builds them (`rules` in `watch/sweep.ts`),
// without importing the sweep: recall reads app time, and the sweep's imports lead back to recall.
import { rulesFor } from '@uuli/funnel';
import { memory } from '@uuli/memory';

/** `store`: what is never kept (the day's rules); `say`: what never goes to an AI. */
export async function guardRules() {
  const stored = await (await memory()).guardrails();
  return { store: rulesFor('day', stored), say: rulesFor('say', stored) };
}
