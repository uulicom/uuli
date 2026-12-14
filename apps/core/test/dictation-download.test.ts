import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { homedir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('dictation-download', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const models = await import('@uuli/models');
const platform = await import('@uuli/platform');
const homes = await import('../src/lib/server/homes.ts');

test('only a recorded download can request pinned files, and installation leaves selection alone', async (t) => {
  const mem = await memory();
  const id = 'whisper-tiny';
  const fixture = {
    repo: 'example/test',
    rev: 'abc',
    files: [['weights', 5, createHash('sha256').update('hello').digest('hex')]]
  };
  t.mock.module('@uuli/models', {
    exports: { ...models, dictationFiles: { ...models.dictationFiles, [id]: fixture } }
  });
  t.mock.module('@uuli/platform', {
    exports: { ...platform, os: 'darwin', isSandboxed: () => false }
  });
  t.mock.module('../src/lib/server/homes.ts', { exports: { ...homes, readHome: homedir } });
  let requests = 0;
  let reply = () => new Response('hello');
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests++;
    const [row] = await mem.egress({ limit: 1 });
    assert.equal(row.to, 'huggingface.co');
    assert.equal(row.purpose, 'fetch');
    assert.equal(row.model, id);
    assert.equal(String(url), 'https://huggingface.co/example/test/resolve/abc/weights');
    return reply();
  });
  const { modelStatus, changeModel } = await import('../src/lib/server/ai/dictation-models.ts');
  const initial = await modelStatus();
  assert.equal(initial.canDownload, true);
  assert.equal(requests, 0);
  async function finish() {
    for (let count = 0; count < 200; count++) {
      const status = await modelStatus();
      if (!status.progress) return status;
      await wait(10);
    }
    throw Error('Download never finished');
  }
  await mem.db.query('alter table egress rename to egress_away');
  try {
    assert.equal(await changeModel('download', id), undefined);
    assert.match((await finish()).issue, /record/);
    assert.equal(requests, 0);
  } finally {
    await mem.db.query('alter table egress_away rename to egress');
  }
  assert.equal(await changeModel('download', id), undefined);
  assert.ok(await changeModel('download', id));
  const status = await finish();
  assert.equal(requests, 1);
  assert.equal(status.selected, initial.selected);
  assert.ok(status.models.find((m) => m.id === id)?.installed);
  assert.equal(await changeModel('remove', id), undefined);
  reply = () => new Response('wrong');
  assert.equal(await changeModel('download', id), undefined);
  assert.match((await finish()).issue, /Whisper Tiny.*integrity check/);
  reply = () => new Response(null, { status: 404 });
  assert.equal(await changeModel('download', id), undefined);
  assert.match((await finish()).issue, /HTTP 404/);
});
