import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { modelStore, runtimePacks } from '../src/runtime.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'packs-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cache = join(home, 'cache');
  const path = 'Xenova/test/model.bin';
  mkdirSync(join(home, 'Xenova/test'), { recursive: true });
  const pin = (path: string, b: Buffer) => ({
    path,
    bytes: b.length,
    sha256: createHash('sha256').update(b).digest('hex')
  });
  function make(text: string) {
    const data = Buffer.from(text);
    writeFileSync(join(home, path), data);
    const tar =
      process.platform === 'win32'
        ? join(process.env.SystemRoot!, 'System32/tar.exe')
        : '/usr/bin/tar';
    const bytes = execFileSync(tar, ['-czf', '-', '-C', home, path], {
      env: { COPYFILE_DISABLE: '1' },
      windowsHide: true
    });
    const search = { ...pin('search/v1.tar.gz', bytes), files: [pin(path, data)] };
    return { bytes, packs: { ...runtimePacks, search } };
  }
  const original = make('one');
  const start = (get: typeof fetch, packs = original.packs) => {
    const view = mkdtempSync(join(home, 'view-'));
    const store = modelStore(cache, view, (_, send) => send(), get, packs);
    return { file: join(view, path), ...store };
  };
  return { make, start, ...original };
}

test('one transfer serves concurrent calls, offline restart and rollback', async (t) => {
  const { make, start, bytes } = fixture(t);
  let requests = 0;
  const app = start(async (url, options) => {
    assert.equal(url, 'https://models.uuli.com/search/v1.tar.gz');
    assert.equal(options?.redirect, 'error');
    requests++;
    return new Response(new Uint8Array(bytes));
  });
  await Promise.all([app.ensure('search'), app.ensure('search')]);
  assert.equal(requests, 1);
  const update = make('two');
  const newer = start(async () => new Response(new Uint8Array(update.bytes)), update.packs);
  await newer.ensure('search');
  assert.equal(readFileSync(newer.file, 'utf8'), 'two');
  const offline = start(async () => assert.fail());
  await offline.ensure('search');
  assert.equal(readFileSync(offline.file, 'utf8'), 'one');
  writeFileSync(offline.file, 'bad');
  const repair = start(async () => new Response(new Uint8Array(bytes)));
  await repair.ensure('search');
  assert.equal(readFileSync(repair.file, 'utf8'), 'one');
});

test('an interrupted download resumes only at the correct byte', async (t) => {
  const { start, bytes } = fixture(t);
  const first = start(async () => new Response(new Uint8Array(bytes.subarray(0, 12))));
  await assert.rejects(first.ensure('search'), /Interrupted/);
  assert.ok(!existsSync(first.file));
  const retry = start(async (_, options) => {
    assert.equal(new Headers(options?.headers).get('range'), 'bytes=12-');
    return new Response(new Uint8Array(bytes.subarray(12)), {
      status: 206,
      headers: { 'content-range': 'bytes 12-' + (bytes.length - 1) + '/' + bytes.length }
    });
  });
  await retry.ensure('search');
  assert.ok(retry.status('search').ready);
});

test('an ignored range restarts cleanly and corrupt archives never activate', async (t) => {
  const { start, bytes } = fixture(t);
  for (const body of [Buffer.alloc(bytes.length), bytes.subarray(0, 5)]) {
    const app = start(async () => new Response(new Uint8Array(body)));
    await assert.rejects(app.ensure('search'));
    assert.ok(!existsSync(app.file));
  }
  const app = start(async () => new Response(new Uint8Array(bytes)));
  await app.ensure('search');
  assert.ok(app.status('search').ready);
});
