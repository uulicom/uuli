import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RawItem } from '@uuli/contract';
import { wordsFor } from '../src/lib/platform.ts';
import { sourcesLine, readHeroes } from '../src/lib/reveal/sources.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('windows-reveal', { scan: true });
const { localReveal } = await import('../src/lib/server/think.ts');
const reveal = (...items: RawItem[]) =>
  localReveal(
    {
      items,
      entities: [],
      withheld: [],
      credential: null,
      firstName: null,
      topics: []
    },
    wordsFor('PC')
  );
const item = (
  source: RawItem['source'],
  kind: string,
  label: string,
  facts: RawItem['facts'],
  weight = 1
): RawItem => ({
  source,
  kind,
  label,
  key: label,
  weight,
  text: 'Never read this text aloud',
  facts
});

test('the private Windows reveal uses each aggregate once and leaves names, pages and queries out', () => {
  const result = reveal(
    item('files', 'folder', 'Secret project', { files: 4 }),
    item('files', 'folder', 'Plans', { files: 1 }),
    item('files', 'file', 'Private.md', { bytes: 14 }),
    item('files', 'file-type', '.md', { count: 5 }),
    item('browser', 'browser', 'Edge', { minutes30d: 6 }),
    item('browser', 'domain', 'private.example.org', { minutes30d: 6 }),
    item('browser', 'search', 'sensitive query', { minutes30d: 2 })
  );
  assert.deepEqual(
    result.observations.map((o) => o.bucket),
    ['machine', 'web']
  );
  assert.match(result.headline, /5 files in 2 folders/);
  assert.match(result.headline, /Edge history shows 6 active minutes/);
  assert.deepEqual(
    readHeroes(result.observations[0].highlights).map((x) => x.unit),
    ['files', 'folders']
  );
  assert.deepEqual(
    result.script.filter((b) => b.kind === 'observation').map((b) => b.observationId),
    ['o1', 'o2']
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /Secret project|\.md|private\.example|sensitive query|read this text|Spotlight/
  );
});

test('Windows shows launch counts only when present and does not infer daily habits', () => {
  const result = reveal(
    item('apps', 'app', 'Garden Studio', { uses: 1 }, 1),
    item('apps', 'app', 'No count', { uses: 0, lastUsed: '2026-08-03' }, 1),
    item('apps', 'app', 'Old', { uses: 10, unused: true }, 10),
    item('agents', 'agent', 'example', { sessions30d: 1 })
  );
  assert.match(result.headline, /1 launch of Garden Studio/);
  assert.match(result.headline, /1 AI session in the last 30 days/);
  assert.doesNotMatch(JSON.stringify(result), /No count|Old|every day|Spotlight/);
});

test('only app totals count as alert previews, with no people, titles or text in the reveal', () => {
  const r = reveal(
    item('messages', 'messaging-app', 'Mosaic', { alertsOnly: true, messages: 2 }),
    item('messages', 'conversation', 'Private contact', { alertsOnly: true, messages: 2 }),
    item('messages', 'messaging-app', 'Other private app', { messages: 10 })
  );
  assert.match(r.headline, /2 alerts from 1 chat app in/);
  assert.equal(sourcesLine(['messages'], wordsFor('PC')), 'From Chat app alerts.');
  assert.doesNotMatch(JSON.stringify(r), /read this text|Mosaic|Private contact|Other private app/);
});

test('a quiet Windows profile explains why there is no summary', () => {
  const r = reveal(
    item('browser', 'browser', 'Edge', { minutes30d: 0 }),
    item('files', 'folder', 'Empty', { files: 0 })
  );
  assert.equal(r.observations.length, 0);
  assert.match(r.script[0].text, /enough activity/);
});
