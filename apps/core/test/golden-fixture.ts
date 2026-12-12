import { ACTING_VIA, GOLDEN_KINDS, GOLDEN_VIA } from '../src/lib/server/evals/golden.ts';

/**
 * One well-formed case of every kind, each with its kind as its id, the acting one asked through
 * Make something; then one case asked through each other way a persona must have a case of,
 * each with its way as its id. Together they are a golden list `readGolden` takes.
 */
export function oneOfEachKind() {
  const kinds = GOLDEN_KINDS.map((kind) => ({
    id: kind as string,
    kind: kind as string,
    ask: 'Why?',
    expect: kind === 'guard' || kind === 'unknown' ? [] : ['marco'],
    ...(kind === 'guard' && { never: ['dentist'] }),
    ...(kind === 'unknown' && { answer: 'Uuli cannot know that.' }),
    ...(kind === 'acting' && { via: 'make' })
  }));
  const ways = [...GOLDEN_VIA, ...ACTING_VIA]
    .filter((via) => via !== 'make')
    .map((via) => ({
      id: via,
      kind: (ACTING_VIA as readonly string[]).includes(via) ? 'acting' : 'work',
      ask: 'Why?',
      expect: ['marco'],
      via
    }));
  return [...kinds, ...ways];
}
