import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Reveal } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('reveal-diagnostics', { closeMemory: true });
const { openRevealReport, localRevealDiagnostics } =
  await import('#lib/server/reveal/diagnostics.ts');
const { checkRelations, renderRevealNames } = await import('#lib/server/reveal/relations.ts');
const { samplePassages } = await import('#lib/server/reveal/sample-passages.ts');
const { memory } = await import('@uuli/memory');

test('private diagnostics count sampling, naming and repeated receipts without retaining their contents', async () => {
  const id = randomUUID();
  const dir = join(root, 'reports');
  assert.equal(localRevealDiagnostics(id), undefined);
  assert.equal(openRevealReport(dir, id), undefined);
  mkdirSync(dir);
  const trace = openRevealReport(dir, id);
  assert.ok(trace);
  assert.equal(openRevealReport(dir, id), undefined);
  const mem = await memory();
  const at = new Date().toISOString();
  const rows = [1, 2, 3].map((n) => ({
    id: 'fictional-' + n,
    item: 'test-item-' + n,
    source: 'messages',
    kind: 'message',
    conversation: 'fictional-private-handle',
    app: 'Messages',
    at,
    text: 'fictional private text'
  }));
  await mem.upsertPassages(rows);
  const picked = await samplePassages(
    mem.db,
    { items: rows.map((r) => r.item) },
    6,
    'UTC',
    trace,
    'summary-topic'
  );
  assert.equal(picked.length, 1);
  assert.equal(
    renderRevealNames('contact 4 and contact 9', { 'contact 4': 'Fictional Name' }, 'packs', trace),
    'Fictional Name and contact 9'
  );
  checkRelations(
    [
      {
        person: 'P1',
        is: 'friend',
        said: 'fictional private text',
        speaker: 'user',
        basis: 'explicit'
      }
    ],
    { P1: ['e:fictional'] },
    { P1: [{ speaker: 'contact', words: 'fictional private text' }] },
    trace
  );
  const obs = {
    about: ['e:fictional'],
    evidence: [{ source: 'messages', detail: 'fictional private detail' }]
  };
  trace.saved('packs', { observations: [obs, obs] } as Reveal);
  const file = join(dir, id + '.jsonl');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const raw = readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, /fictional|contact [49]|test-item|private detail/i);
  const [, sample, names, relation, saved] = raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual([sample.eligibleRows, sample.distinctExamples, sample.picked], [3, 1, 1]);
  assert.deepEqual([names.restored, names.unresolved], [1, 1]);
  assert.equal(relation.outcome, 'wrong-speaker');
  assert.deepEqual(saved.observations[0], {
    subjects: [1],
    receipts: [{ source: 'messages', example: 1 }]
  });
  assert.deepEqual(saved.observations[0], saved.observations[1]);
});
