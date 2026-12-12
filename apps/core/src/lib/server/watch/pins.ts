// What the user set on an item themselves, which no later line from someone else changes. Its own
// file so every writer of the list reads the same pins: `path.ts` (`attach`) and `keepers.ts`
// (`keep`'s join), without importing each other.
import { standing } from '../truth/now.ts';
import type { Keeper } from './keepers.ts';

/** The fields an item's own words pin. */
export interface Pins {
  due: boolean;
  title: boolean;
}

/**
 * The fields an item's own words pin: a date the user gave (their `item.due` word, bound to it),
 * and a title they typed or renamed (their `item.summary` word, or their own words kept as typed).
 */
export async function pinsOf(k: Pick<Keeper, 'id' | 'title_by' | 'sorter'>): Promise<Pins> {
  const said = await standing({
    subjects: [`item:${k.id}`],
    slots: ['item.due', 'item.summary'],
    sources: ['you']
  }).catch(() => []);
  return {
    due: said.some((c) => c.slot === 'item.due'),
    title:
      said.some((c) => c.slot === 'item.summary') || (k.title_by === 'you' && k.sorter === 'you')
  };
}
