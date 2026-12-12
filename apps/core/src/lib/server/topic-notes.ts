// Search the user's current notes when they open a topic. A related note is displayed alongside
// the original evidence. The lookup never changes a claim or declares an activity current or past.
import { embedOne, onScale } from '@uuli/models';
import { FIND_MEANING, tokensOf } from './kept-search.ts';
import { onlyNotRight, toldUuli } from './truth/bind.ts';
import { nearestClaims } from './truth/near.ts';
import { heldAt, standing } from './truth/now.ts';

export async function topicNotes(
  label: string,
  topic: unknown,
  now = new Date()
): Promise<string[]> {
  const notes = heldAt(await standing({ sources: ['you'], slots: [null] }), now).filter(
    (c) => c.status === 'standing' && toldUuli(c) && !onlyNotRight(c)
  );
  const name = tokensOf(label).join(' ');
  if (!name || !notes.length) return [];
  const ref = typeof topic === 'string' ? 'topic:' + topic : null;
  const vector = await embedOne(label, { query: true }).catch(() => null);
  const ranked = await nearestClaims(notes, vector);
  return ranked
    .filter(({ claim, score }) => {
      const named = [claim.words, claim.text].some(
        (s) => s && (' ' + tokensOf(s).join(' ') + ' ').includes(' ' + name + ' ')
      );
      return (
        (ref && (claim.subject === ref || claim.about.includes(ref))) ||
        named ||
        onScale(score) >= FIND_MEANING
      );
    })
    .map(({ claim }) => claim.id);
}
