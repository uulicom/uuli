// A telling that rests on the same words as a calendar change made this turn holds until that
// occurrence's day (round 2c, T2 hand-off 1): "only once, the class moves to Saturday" is that
// Saturday, not for good. Spans and days are compared, never what the words say: for any wording,
// the note ends on the day exactly when its `because` and the change's cover some of the same
// typed words. Every word here is invented or random.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { anyWording, forAll, noiseText, seedOf, type Rng } from './property/gen.ts';

useThrowawayHome('note-holds-to-occurrence');

const { heldToOccurrence, spanAt } = await import('../src/lib/server/ask.ts');
type Turn = Parameters<typeof heldToOccurrence>[1];
type Note = Parameters<typeof heldToOccurrence>[0][number];

const DAY = '2026-12-12';

/** A turn whose calendar tool did one change resting on `because`, on `DAY`. */
const turnOf = (typed: string, because: string, waiting = false): Turn =>
  ({
    calendar: {
      chat: 'c1',
      line: null,
      typed,
      done: [{ tool: 'move_event', change: 'ch1', waiting, because, day: DAY }]
    }
  }) as unknown as Turn;

/** Words that are each different, so a span is found in one place only. */
function uniqueWords(r: Rng): string[] {
  const words = `${anyWording(r)} ${noiseText(r, 8)}`
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  return words.filter((w, i) => words.indexOf(w) === i);
}

/** A run of whole words from `from` up to, not including, `to`. */
const span = (words: string[], from: number, to: number) => words.slice(from, to).join(' ');

test('a note ends on the occurrence day exactly when its words and the change share a typed word', async () => {
  await forAll(
    seedOf('note-holds-to-occurrence'),
    300,
    (r) => {
      const words = uniqueWords(r);
      const n = words.length;
      const a = r.int(0, n - 1);
      const b = r.int(a + 1, n);
      const c = r.int(0, n - 1);
      const d = r.int(c + 1, n);
      return { words, cal: [a, b] as const, note: [c, d] as const };
    },
    async ({ words, cal, note }) => {
      const typed = words.join(' ');
      const n: Note = { text: 'a note', because: span(words, note[0], note[1]) };
      const [out] = heldToOccurrence([n], turnOf(typed, span(words, cal[0], cal[1])));
      const overlap = cal[0] < note[1] && note[0] < cal[1];
      if (overlap) return out.holds?.until === DAY || `no end: ${JSON.stringify(out)}`;
      return out.holds === undefined || `an end with no shared word: ${JSON.stringify(out)}`;
    }
  );
});

test('a pending change cannot become a fact; an existing end and unrelated facts stay as given', async () => {
  const typed = 'only this once the pottery class moves to saturday same time';
  const because = 'the pottery class moves to saturday';
  const n: Note = { text: 'Pottery moves to Saturday', because };
  assert.deepEqual(heldToOccurrence([n], turnOf(typed, because, true)), []);
  const own: Note = { ...n, holds: { until: '2026-12-20' } };
  assert.deepEqual(heldToOccurrence([own], turnOf(typed, because))[0].holds, {
    until: '2026-12-20'
  });
  const apart: Note = { text: 'Same time', because: 'same time' };
  assert.deepEqual(heldToOccurrence([n, apart], turnOf(typed, because, true)), [apart]);
  assert.equal(heldToOccurrence([apart], turnOf(typed, 'pottery class'))[0].holds, undefined);
  const [moved] = heldToOccurrence([n], turnOf(typed, 'only this once'));
  assert.equal(moved.holds, undefined, 'the note rests on other words than the change');
  const [held] = heldToOccurrence([n], turnOf(typed, 'class moves'));
  assert.deepEqual(held.holds, { until: DAY });
  assert.equal(held.changes, true);
});

test('a span is read as the consent gate reads words, with "..." leaving words out', () => {
  const typed = 'Move the Pottery class, only THIS once, to Saturday!';
  assert.deepEqual([...spanAt(typed, 'pottery class')], [2, 3]);
  assert.deepEqual([...spanAt(typed, 'move the ... to saturday')], [0, 1, 7, 8]);
  assert.equal(spanAt(typed, 'not there at all').size, 0);
});
