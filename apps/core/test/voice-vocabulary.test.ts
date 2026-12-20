import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { transcribe } from '../src/lib/voice/listen.ts';

useThrowawayHome('vocabulary', { closeMemory: true });
const { applyVocabulary, refineUuli, saveVocabulary, vocabulary } =
  await import('../src/lib/server/vocabulary.ts');
const uuli = { write: 'Uuli', heard: ['Oli'] };

test('Uuli starts with four editable tags and removing them persists', async () => {
  const entries = await vocabulary();
  assert.deepEqual(entries, [{ write: 'Uuli', heard: ['Ooly', 'OOlee', 'Uli', 'Oli'] }]);
  assert.equal(applyVocabulary('Ooly, oolee, ULI and Oli.', entries), 'Uuli, Uuli, Uuli and Uuli.');
  const ordinary = 'Who lives here? I only watch Hulu.';
  assert.equal(applyVocabulary(ordinary, entries), ordinary);
  await saveVocabulary([uuli]);
  assert.deepEqual(await vocabulary(), [uuli]);
  await saveVocabulary([]);
  assert.deepEqual(await vocabulary(), []);
});

test('older rows group by spelling and keep precedence over built-in tags', async () => {
  const { memory } = await import('@uuli/memory');
  const store = await memory();
  await store.setSetting('dictationVocabulary', [
    { write: 'Uuli', heard: 'Ollie' },
    { write: 'Uuli', heard: 'OLI' },
    { write: 'Uli', heard: '' },
    { write: 'ToolKit', heard: 'tool kit' },
    { write: 'ToolKit', heard: 'tool kits' }
  ]);
  const entries = await vocabulary();
  assert.deepEqual(entries, [
    { write: 'Uuli', heard: ['Ollie', 'OLI', 'Ooly', 'OOlee'] },
    { write: 'Uli', heard: [] },
    { write: 'ToolKit', heard: ['tool kit', 'tool kits'] }
  ]);
  assert.equal(applyVocabulary('Uli, Oli, tool kit', entries), 'Uli, Uuli, ToolKit');
  await saveVocabulary(entries);
  assert.deepEqual(await vocabulary(), entries);
  await store.setSetting('dictationVocabulary', [{ write: 'Other', heard: 'uuli' }]);
  assert.deepEqual(await vocabulary(), [{ write: 'Other', heard: ['uuli'] }]);
});

test('repeated spellings merge and tags deduplicate regardless of case', async () => {
  const result = await saveVocabulary([
    { write: 'Uuli', heard: ['Oli', 'OLI', 'uuli'] },
    { write: 'Uuli', heard: [' Ollie ', 'Oli'] }
  ]);
  assert.deepEqual(result, { entries: [{ write: 'Uuli', heard: ['Oli', 'Ollie'] }] });
});

test('dictation matches whole words, spelling and punctuation, including technical names', () => {
  assert.equal(
    applyVocabulary(
      'OLI, oli’s, uuli. Solid, Oli2, éoli, oli_app. C++ node.js NodeXjs cafe\u0301!',
      [
        uuli,
        { write: 'Node.js', heard: [] },
        { write: 'C++', heard: ['see plus plus'] },
        { write: 'Café', heard: [] }
      ]
    ),
    'Uuli, Uuli’s, Uuli. Solid, Oli2, éoli, oli_app. C++ Node.js NodeXjs Café!'
  );
});

test('longest phrase wins, replacement text stays literal and is never matched again', () => {
  assert.equal(
    applyVocabulary('Oli   dev, Oli and see plus plus.', [
      uuli,
      { write: 'Uuli Dev', heard: ['oli dev'] },
      { write: 'Studio', heard: ['Uuli and'] },
      { write: 'C++ $&', heard: ['see plus plus'] }
    ]),
    'Uuli Dev, Uuli and C++ $&.'
  );
});

test('invalid or ambiguous changes leave saved entries intact', async () => {
  assert.deepEqual(await saveVocabulary([{ write: ' Uuli ', heard: [' Oli '] }]), {
    entries: [uuli]
  });
  for (const value of [
    null,
    [null],
    [{ write: '  ' }],
    [{ write: 'line\nbreak' }],
    [{ write: 'a'.repeat(101) }],
    [{ write: 'ghp' + '_' + 'a'.repeat(36) }],
    [{ write: 'Text', heard: [null] }],
    [{ write: 'Text', heard: ['word', 'line\nbreak'] }],
    [{ write: 'Text', heard: ['ghp' + '_' + 'a'.repeat(36)] }],
    [{ write: 'Text', heard: Array(1000).fill('word') }],
    [uuli, { write: 'Other', heard: ['OLI'] }],
    [uuli, { write: 'oli' }]
  ]) {
    assert.ok('error' in (await saveVocabulary(value)));
  }
  assert.deepEqual(await vocabulary(), [uuli]);
  await saveVocabulary([]);
});

test('the next Dictation request sees saved changes and removals, other voice requests stay untouched', async (t) => {
  const models = await import('@uuli/models');
  const { memory } = await import('@uuli/memory');
  await (await memory()).setSetting('dictationModel', { id: 'base-en', language: 'en' });
  t.mock.module('../src/lib/server/model-packs.ts', {
    exports: { modelStore: () => undefined, ensureModel: async () => {} }
  });
  let heard = 'Oli and ollie.';
  const hints: boolean[] = [];
  t.mock.module('@uuli/models', {
    exports: {
      ...models,
      usesPacks: () => true,
      transcribe: async (_audio: Float32Array, options?: { hintUuli: boolean }) => {
        hints.push(!!options?.hintUuli);
        return options?.hintUuli ? 'Open Uuli.' : heard;
      }
    }
  });
  const settings = await import('../src/routes/api/listen/vocabulary/+server.ts');
  const { POST } = await import('../src/routes/api/listen/+server.ts');
  const url = new URL('http://localhost/api/listen/vocabulary');
  async function save(entries: (typeof uuli)[]) {
    const request = new Request(url, { method: 'POST', body: JSON.stringify({ entries }) });
    const result = await settings.POST({ request } as Parameters<typeof settings.POST>[0]);
    assert.deepEqual(await result.json(), { entries });
    assert.deepEqual(await (await settings.GET()).json(), { entries });
  }
  t.mock.method(globalThis, 'fetch', (path: string, init: RequestInit) => {
    const request = new Request(new URL(path, url), init);
    return POST({ request, url: new URL(request.url) } as Parameters<typeof POST>[0]);
  });
  const audio = new Float32Array(16000);
  const dictate = () => transcribe(audio, { dictation: true });
  await save([uuli]);
  assert.equal(await dictate(), 'Uuli and ollie.');
  assert.equal(await transcribe(audio), 'Oli and ollie.');
  const alternate = { write: 'Uuli', heard: ['Ollie'] };
  await save([{ write: 'Uuli', heard: ['Oli', 'Ollie'] }]);
  assert.equal(await dictate(), 'Uuli and Uuli.');
  await save([alternate]);
  assert.equal(await dictate(), 'Oli and Uuli.');
  await save([]);
  assert.equal(await dictate(), 'Oli and ollie.');
  assert.deepEqual(hints, [false, false, false, false, false]);
  heard = 'Open Hulu.';
  assert.equal(await dictate(), heard);
  await save([uuli]);
  assert.equal(await dictate(), 'Open Uuli.');
  assert.equal(await transcribe(audio), heard);
  assert.deepEqual(hints.slice(5), [false, false, true, false]);
});

test('a second listen may change only similar sounds when all other words agree', async () => {
  const check = (first: string, second: string) => refineUuli(first, [uuli], async () => second);
  assert.equal(await check('Hulu, can you help?', 'uuli can you help.'), 'Uuli, can you help?');
  assert.equal(await check('Who lives listening.', 'Uuli’s listening.'), 'Uuli’s listening.');
  assert.equal(await check('Try oo-li', 'Try Uuli'), 'Try Uuli');
  assert.equal(await check('Fully.', 'Uuli'), 'Uuli.');
  assert.equal(await check('Fully charged.', 'Fully charged.'), 'Fully charged.');
  assert.equal(await check('Only is listening.', 'Uuli is listening.'), 'Uuli is listening.');
  assert.equal(await check('Who lives here?', 'Who lives here?'), 'Who lives here?');
  assert.equal(
    await check('Open Hulu and check the time.', 'Open Uuli'),
    'Open Hulu and check the time.'
  );
  assert.equal(await check('Open Hulu now.', 'Open Uuli later.'), 'Open Hulu now.');
  assert.equal(await check('I only use Hulu.', 'I only use Hulu.'), 'I only use Hulu.');
  assert.equal(
    await refineUuli('Open Hulu', [uuli], async () => {
      throw Error();
    }),
    'Open Hulu'
  );
  let count = 0;
  const again = async () => {
    count++;
    return 'Uuli';
  };
  assert.equal(await refineUuli('Hulu', [uuli, { write: 'Hulu', heard: [] }], again), 'Hulu');
  assert.equal(await refineUuli('Ordinary speech', [uuli], again), 'Ordinary speech');
  assert.equal(await refineUuli('only', [], again), 'only');
  assert.equal(count, 0);
});
