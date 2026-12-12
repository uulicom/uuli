// The end of a chat turn for what its notes bear on (round 2, Shape B,
// docs/decisions/2026-12-09_a-telling-reaches-everything-it-is-about.md): for any notes and any
// things each bears on, every thing is settled by what the turn changed, or logged as left with a
// reason. None is skipped and none is asked: the chat's AI was given every line and settled what it
// chose. Every ref and word here is invented.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { forAll, noiseText, seedOf, type Rng } from './property/gen.ts';

useThrowawayHome('note-bearing', { tmp: true });

const { settleNotes } = await import('#lib/server/ask.ts');
type Note = import('#lib/server/noted.ts').Note;
type Bearing = import('#lib/server/live/bearing.ts').Bearing;

const KINDS = ['item', 'rule', 'told', 'event', 'belief'] as const;

/** One thing a telling bears on, of any kind, found any way. */
function genBearing(r: Rng, i: number): Bearing {
  const kind = r.pick(KINDS);
  const prefix = kind === 'told' || kind === 'belief' ? 'claim' : kind;
  return {
    ref: `${prefix}:x-${i}`,
    kind,
    text: noiseText(r),
    state: 'standing',
    by: r.pick(['id', 'same-text'] as const),
    links: r.int(0, 3)
  };
}

const logged: string[] = [];
const info = console.info;
before(async () => {
  await emptyMemory();
  console.info = (line: string) => logged.push(String(line));
});
after(() => {
  console.info = info;
});

test('every thing a note bears on is settled or left with a reason, once, and none is asked', async () => {
  await forAll(
    seedOf('note-bearing: every thing'),
    60,
    (r) => {
      let n = 0;
      const notes = Array.from({ length: r.int(1, 3) }, (): Note => ({
        text: noiseText(r),
        ...(r.chance(0.6) ? { changes: true as const } : {}),
        bearing: Array.from({ length: r.int(0, 6) }, () => genBearing(r, n++))
      }));
      const refs = notes.flatMap((x) => x.bearing!.map((b) => b.ref));
      const answered = new Set(refs.filter(() => r.chance(0.3)));
      return { notes, answered };
    },
    async ({ notes, answered }) => {
      logged.length = 0;
      const out = await settleNotes(
        notes,
        notes.map((x) => ({ text: x.text })),
        answered,
        notes.flatMap((note) => note.bearing!.map((b) => ({ cite: b.ref })))
      );
      for (const [i, note] of notes.entries()) {
        const asked = new Set((out[i].still ?? []).map((s) => `claim:${s.claim}`));
        for (const b of note.bearing!) {
          const left = logged.filter((l) => l.includes(` ${b.ref}: `));
          const ways = [answered.has(b.ref), asked.has(b.ref), left.length > 0].filter(Boolean);
          if (ways.length !== 1) return `${b.ref} came back ${ways.length} ways`;
          if (left.length > 1) return `${b.ref} left twice`;
          if (asked.has(b.ref)) return `${b.kind} asked in a chat, whose AI settles it`;
        }
      }
      return true;
    }
  );
});

test('a note that bears on nothing comes back as it was', async () => {
  const noted = [{ text: 'I took the ferry to Lundy.' }];
  assert.deepEqual(await settleNotes([{ text: noted[0].text }], noted, new Set(), []), noted);
});

test('a correction asks about a claim that did not fit until another tool shows it', async () => {
  const claims: Bearing[] = Array.from({ length: 9 }, (_, i) => ({
    ref: `claim:c:${i}`,
    kind: 'told',
    text: `Rehearsal ${i}`,
    state: 'standing',
    by: 'id',
    links: 1
  }));
  const note: Note = { text: 'Rehearsal moved.', changes: true, bearing: claims };
  const evidence = claims.slice(0, 8).map((b) => ({ cite: b.ref.replace('claim:', 'told:') }));
  const settle = () => settleNotes([note], [{ text: note.text }], new Set(), evidence);
  assert.deepEqual((await settle())[0].still, [{ claim: 'c:8', text: 'Rehearsal 8' }]);
  evidence.push({ cite: 'told:c:8' });
  assert.equal((await settle())[0].still, undefined);
});
