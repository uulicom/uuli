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
  const fixture: Parameters<typeof models.intact>[1] = {
    repo: 'example/test',
    rev: 'abc',
    files: [['weights', 5, createHash('sha256').update('hello').digest('hex')]]
  };
  // Hold one poll between checking the file and reporting the result.
  const downloading = Promise.withResolvers<void>();
  const scanned = Promise.withResolvers<void>();
  const installed = Promise.withResolvers<void>();
  let holdScan = false;
  t.mock.module('@uuli/models', {
    exports: {
      ...models,
      dictationFiles: { ...models.dictationFiles, [id]: fixture },
      async intact(...args: Parameters<typeof models.intact>) {
        const ok = await models.intact(...args);
        if (holdScan && args[1] === fixture) {
          holdScan = false;
          scanned.resolve();
          await installed.promise;
        }
        return ok;
      }
    }
  });
  t.mock.module('@uuli/platform', {
    exports: { ...platform, os: 'darwin', isSandboxed: () => false }
  });
  t.mock.module('../src/lib/server/homes.ts', { exports: { ...homes, readHome: homedir } });
  let requests = 0;
  let reply = () => new Response('hello');
  let mirror = () => new Response(null, { status: 404 });
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests++;
    const [row] = await mem.egress({ limit: 1 });
    assert.equal(row.to, url.hostname);
    assert.equal(row.purpose, 'fetch');
    assert.equal(row.model, id);
    assert.equal(row.pieces, 1);
    assert.equal(row.bytes, Buffer.byteLength(String(url)));
    if (url.hostname === 'models.uuli.com') {
      assert.equal(String(url), 'https://models.uuli.com/sha256/' + fixture.files[0][2]);
      return mirror();
    }
    assert.equal(String(url), 'https://huggingface.co/example/test/resolve/abc/weights');
    downloading.resolve();
    await scanned.promise;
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
  await downloading.promise;
  holdScan = true;
  const poll = modelStatus();
  await scanned.promise;
  const status = await finish();
  installed.resolve();
  const stale = await poll;
  assert.equal(stale.models.find((m) => m.id === id)?.installed, false);
  assert.equal(stale.progress?.id, id, 'a poll that missed the installation must poll again');
  assert.equal(requests, 1);
  assert.equal(status.selected, initial.selected);
  assert.ok(status.models.find((m) => m.id === id)?.installed);
  assert.equal(await changeModel('remove', id), undefined);
  reply = () => new Response('wrong');
  assert.equal(await changeModel('download', id), undefined);
  assert.match((await finish()).issue, /Whisper Tiny.*integrity check/);
  reply = () => new Response(null, { status: 404 });
  const before = requests;
  await mem.db.query(
    "alter table egress add constraint no_mirror check (to_ai <> 'models.uuli.com')"
  );
  try {
    assert.equal(await changeModel('download', id), undefined);
    assert.match((await finish()).issue, /record/);
    assert.equal(requests, before + 1, 'no request to the mirror without a second ledger row');
  } finally {
    await mem.db.query('alter table egress drop constraint no_mirror');
  }
  assert.equal(await changeModel('download', id), undefined);
  assert.match((await finish()).issue, /HTTP 404/);
  mirror = () => new Response('hello');
  assert.equal(await changeModel('download', id), undefined);
  const recovered = await finish();
  assert.ok(recovered.models.find((m) => m.id === id)?.installed);
  assert.equal(recovered.selected, initial.selected);
  const [backup, original] = await mem.egress({ limit: 2 });
  assert.deepEqual([original.to, original.ok], ['huggingface.co', false]);
  assert.deepEqual([backup.to, backup.ok], ['models.uuli.com', true]);
});
