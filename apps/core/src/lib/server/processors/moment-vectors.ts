// Each moment's meaning vector, for the find search. Runs after the moments processor and embeds
// every moment still without one. Apart from moments.ts, which loads no model.
import { memory, momentText, setMomentEmbeddings, unembeddedMoments } from '@uuli/memory';
import { canEmbed, embed } from '@uuli/models';
import { collectingState, DAY_KINDS } from './moments.ts';
import type { CoreProcessor } from './run.ts';

async function run(): Promise<void> {
  const db = (await memory()).db;
  const todo = await unembeddedMoments(db);
  const vectors = await embed(todo.map(momentText));
  await setMomentEmbeddings(
    db,
    todo.map((m, i) => ({ id: m.id, embedding: vectors[i] }))
  );
}

/** Listed after `moments`. With no embedder it listens to nothing, so it never stalls pruning. */
export const momentVectors: CoreProcessor = {
  id: 'uuli.moment-vectors',
  get listens() {
    return canEmbed() ? [...DAY_KINDS] : [];
  },
  active: async (now) => canEmbed() && (await collectingState(now)) !== null,
  run
};
