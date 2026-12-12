// The reveal's built text written again once a line it cites changed (`truth/rebuild.ts`): the
// headline, a sentence at a time, and a chapter's subtitle, through the reveal's gate and ledger.
import { rewriteStale } from '../truth/rebuild.ts';

/** Builds one of the reveal's renderings again: `reveal:headline` or `reveal:chapter:<id>`. */
export async function rebuildReveal(key: string): Promise<void> {
  const headline = key === 'reveal:headline';
  await rewriteStale(key, {
    exit: 'reveal',
    what: headline ? 'the headline of their reveal' : 'a chapter of their reveal',
    ownClaim: headline
  });
}
