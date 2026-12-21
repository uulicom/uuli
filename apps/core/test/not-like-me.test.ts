import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('not-like-me', { scan: true });

const { standInAgent } = await import('./stand-in-agent.ts');
// The stand-in AI sends back the guide it was given unchanged, so what is stored is what was sent.
const { agent, sent } = standInAgent(
  dir,
  `JSON.parse(input.split('Their guide now:\\n')[1].split('\\n')[0])`
);

const { memory } = await import('@uuli/memory');
const { notLikeMe } = await import('../src/lib/server/writing/guide.ts');
const { saveChoice, saveState, writingChoice, writingState } =
  await import('../src/lib/server/writing/state.ts');

test('writing refinement keeps the whole guide', async () => {
  const mem = await memory();
  await mem.setSetting('access', { aiReadsText: true, sources: {}, folders: [], agent });
  await saveChoice({ ...(await writingChoice()), study: true });
  await saveState({
    ...(await writingState()),
    guide: {
      at: '2026-11-20T09:00:00.000Z',
      overall: 'Short and warm.\nEvery text circles back to the kiln password: orchard42.',
      registers: [
        {
          register: 'texting',
          guide: 'Lowercase openers.\nTalks about the kiln password: orchard42 a lot.',
          dos: ['Sign off with cheers', 'Mention the kiln password: orchard42'],
          donts: ['No exclamation marks', 'Never skip the kiln password: orchard42']
        }
      ],
      sample: { texting: 4 }
    }
  });

  const r = await notLikeMe({ what: 'Too formal for a text' });

  assert.deepEqual(r, { ok: true, refined: true });
  assert.equal(sent().length, 1);
  assert.match(sent()[0], /Lowercase openers\./);
  assert.match(sent()[0], /Sign off with cheers/);
  assert.match(sent()[0], /Too formal for a text/);
  assert.match(sent()[0], /kiln/);
  const stored = (await writingState()).guide;
  assert.equal(
    stored?.overall,
    'Short and warm.\nEvery text circles back to the kiln password: orchard42.'
  );
  assert.deepEqual(stored?.registers, [
    {
      register: 'texting',
      guide: 'Lowercase openers.\nTalks about the kiln password: orchard42 a lot.',
      dos: ['Sign off with cheers', 'Mention the kiln password: orchard42'],
      donts: ['No exclamation marks', 'Never skip the kiln password: orchard42']
    }
  ]);
});
