// What a turn says it did comes from the turn's own records, never from the AI's words
// (docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md): `saidFromState`
// gives one line per note, list change, rule and file the turn kept, in that order, once each, and
// nothing when nothing changed. Every person and word here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { forAll, noiseText, seedOf } from './property/gen.ts';

useThrowawayHome('said-from-state', { tmp: true });

const { saidFromState } = await import('../src/lib/server/ask.ts');
type Turn = Parameters<typeof saidFromState>[0];

/** A turn with these records and no calendar change, as the live tools leave it. */
const turnOf = (records: {
  cards?: string[];
  rules?: { act: 'made' | 'changed' | 'removed'; offer?: boolean }[];
}): Turn =>
  ({
    list: {
      chat: 'c-1',
      line: 'l-1',
      own: { text: '', quoted: [] },
      done: (records.cards ?? []).map((card, i) => ({
        tool: 'change_item',
        ids: [`k:${i}`],
        card
      })),
      rules: (records.rules ?? []).map((r, i) => ({ id: `r-${i}`, phrase: 'the boat', ...r }))
    }
  }) as unknown as Turn;

test('a turn that changed nothing says nothing', async () => {
  assert.deepEqual(await saidFromState(null, []), []);
  assert.deepEqual(await saidFromState(turnOf({}), []), []);
});

test('one thing done is one plain line; more are a list, in order, each once', async () => {
  assert.deepEqual(await saidFromState(null, [{ text: 'I sold the kayak to Wren.' }]), [
    'Noted: I sold the kayak to Wren.'
  ]);
  const said = await saidFromState(
    turnOf({
      cards: ['Ticked off: Return the paddle', 'Ticked off: Return the paddle'],
      rules: [{ act: 'made' }, { act: 'changed', offer: true }]
    }),
    [{ text: 'I sold the kayak to Wren.' }]
  );
  assert.deepEqual(said, [
    '- Noted: I sold the kayak to Wren.',
    '- Ticked off: Return the paddle',
    '- Made a rule.',
    '- Waiting for your yes on a rule.'
  ]);
});

test('for any records, each line is one record kept, and nothing else is said', async () => {
  await forAll(
    seedOf('said-from-state: records'),
    40,
    (r) => ({
      notes: Array.from({ length: r.int(0, 3) }, () => ({ text: noiseText(r) })),
      cards: Array.from({ length: r.int(0, 3) }, () => noiseText(r)),
      rules: Array.from({ length: r.int(0, 2) }, () => ({
        act: r.pick(['made', 'changed', 'removed'] as const)
      }))
    }),
    async ({ notes, cards, rules }) => {
      const said = await saidFromState(turnOf({ cards, rules }), notes);
      const kept = [
        ...notes.map((n) => `Noted: ${n.text}`),
        ...cards,
        ...rules.map((x) =>
          x.act === 'removed'
            ? 'Removed a rule.'
            : x.act === 'changed'
              ? 'Changed a rule.'
              : 'Made a rule.'
        )
      ].filter((l, i, all) => l.trim() && all.indexOf(l) === i);
      const plain = said.map((l) => (said.length > 1 ? l.replace(/^- /, '') : l));
      if (said.length > 1 && !said.every((l) => l.startsWith('- '))) return 'a list unmarked';
      return JSON.stringify(plain) === JSON.stringify(kept) || `said ${JSON.stringify(said)}`;
    }
  );
});
