import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dictationFiles } from '../src/dictation-files.ts';
import { installModel, intact, type ModelFiles } from '../src/model-files.ts';
import { utterances } from '../src/parakeet.ts';
import { readManifest } from '../scripts/shipping.ts';

const model: ModelFiles = {
  repo: 'test/speech',
  rev: 'abc',
  files: [['onnx/weights', 5, createHash('sha256').update('hello').digest('hex')]]
};

test('each download has a pinned revision and only named local model files', () => {
  assert.equal(readManifest().dictation, 'parakeet-v2');
  for (const entry of Object.values(dictationFiles)) {
    assert.match(entry.rev, /^[0-9a-f]{40}$/);
    assert.match(entry.repo, /^[\w-]+\/[\w.-]+$/);
    for (const [file, size, hash, source] of entry.files) {
      if (source) {
        assert.match(source.repo, /^[\w-]+\/[\w.-]+$/);
        assert.match(source.rev, /^[a-f0-9]{40}$/);
      }
      assert.match(file, /^(onnx\/)?[\w-]+(?:\.int8)?\.(json|onnx|onnx_data|onnx\.data|txt)$/);
      assert.ok(size > 0);
      assert.match(hash, /^[a-f0-9]{64}$/);
    }
  }
});

test('verify before publishing and recheck a changed file even if its size matches', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'model');
  const calls: string[] = [];
  let progress = 0;
  await installModel(
    dir,
    model,
    async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, 'manual');
      assert.equal(init?.credentials, 'omit');
      return calls.length === 1
        ? Response.redirect('https://cdn.hf.co/file')
        : new Response('hello');
    },
    new AbortController().signal,
    (bytes) => (progress = bytes)
  );
  assert.equal(progress, 5);
  assert.deepEqual(calls, [
    'https://huggingface.co/test/speech/resolve/abc/onnx/weights',
    'https://cdn.hf.co/file'
  ]);
  assert.ok(await intact(dir, model));
  await writeFile(join(dir, 'onnx', 'weights'), 'wrong');
  assert.equal(await intact(dir, model), false);
});

test('invalid bytes, unsafe redirects and cancellation leave no partial installation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const value of ['wrong', 'oversized', 'redirect', 'cross-host', 'forbidden', 'cancel']) {
    const control = new AbortController();
    let calls = 0;
    await assert.rejects(
      installModel(
        join(root, 'test'),
        model,
        async () => {
          calls++;
          if (value === 'redirect') return Response.redirect('https://hf.co.example/files');
          if (value === 'cross-host')
            return Response.redirect('https://models.uuli.com/sha256/' + model.files[0][2]);
          if (value === 'forbidden') return new Response(null, { status: 403 });
          if (value === 'cancel') control.abort();
          return new Response(value);
        },
        control.signal
      )
    );
    assert.equal(calls, 1);
    assert.deepEqual(await readdir(root), []);
  }
});

test('a removed revision switches only unfinished files to their pinned digest URLs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'model');
  const values = ['one', 'two', 'end'];
  const files: ModelFiles['files'] = values.map((value) => [
    value,
    value.length,
    createHash('sha256').update(value).digest('hex')
  ]);
  files[1][3] = { repo: 'test/vocab', rev: 'xyz' };
  const input = { ...model, files };
  const calls: string[] = [];
  const bytes: number[] = [];
  await installModel(
    dir,
    input,
    async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, 'manual');
      assert.equal(init?.credentials, 'omit');
      if (calls.length === 2) return new Response(null, { status: 404 });
      return new Response(values[calls.length === 1 ? 0 : calls.length - 2]);
    },
    new AbortController().signal,
    (n) => bytes.push(n)
  );
  assert.deepEqual(calls, [
    'https://huggingface.co/test/speech/resolve/abc/one',
    'https://huggingface.co/test/vocab/resolve/xyz/two',
    'https://models.uuli.com/sha256/' + files[1][2],
    'https://models.uuli.com/sha256/' + files[2][2]
  ]);
  assert.equal(bytes.at(-1), 9);
  assert.ok(await intact(dir, input));
});

test('the mirror starts fresh after an interruption and ignores the earlier partial bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'model');
  const bytes: number[] = [];
  let calls = 0;
  await installModel(
    dir,
    model,
    async (url, init) => {
      const range = new Headers(init?.headers).get('Range');
      if (++calls === 1) return new Response('xx');
      if (calls === 2) {
        assert.equal(range, 'bytes=2-');
        return new Response(null, { status: 503, headers: { 'Retry-After': '120' } });
      }
      assert.equal(range, null);
      assert.equal(String(url), 'https://models.uuli.com/sha256/' + model.files[0][2]);
      return new Response('hello');
    },
    new AbortController().signal,
    (n) => bytes.push(n)
  );
  assert.deepEqual(bytes, [2, 0, 5]);
  assert.ok(await intact(dir, model));
});

test('the fallback rejects redirects, invalid files, cancellation and missing ledger entries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const mode of ['redirect', 'wrong', 'oversized', 'cancel', 'blocked', 'both missing']) {
    const control = new AbortController();
    const calls: string[] = [];
    await assert.rejects(
      installModel(
        join(root, 'model'),
        model,
        async (url) => {
          calls.push(String(url));
          if (calls.length === 1) {
            if (mode === 'cancel') control.abort();
            return new Response(null, { status: 410 });
          }
          if (mode === 'redirect') return Response.redirect('https://cdn.hf.co/other');
          if (mode === 'both missing') return new Response(null, { status: 404 });
          return new Response(mode);
        },
        control.signal,
        undefined,
        async (host, _urls, receive) => {
          if (mode === 'blocked' && host === 'models.uuli.com') throw Error('No ledger');
          await receive();
        }
      )
    );
    assert.equal(calls.length, mode === 'cancel' || mode === 'blocked' ? 1 : 2);
    assert.deepEqual(await readdir(root), []);
  }
});

test('Parakeet splits long audio near a pause and keeps every sample', () => {
  const audio = new Float32Array(64 * 16000).fill(0.2);
  audio.fill(0, 24 * 16000, 24 * 16000 + 320);
  const parts = [...utterances(audio)];
  assert.equal(parts[0].length, 24 * 16000 + 160);
  assert.ok(parts.every((part) => part.length <= 30 * 16000));
  assert.equal(
    parts.reduce((n, part) => n + part.length, 0),
    audio.length
  );
});

test('a dropped stream resumes the unfinished file and verifies the combined bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'test');
  const progress: number[] = [];
  const ranges: (string | null)[] = [];
  await installModel(
    dir,
    model,
    async (url, init) => {
      ranges.push(new Headers(init?.headers).get('Range'));
      if (ranges.length === 1) {
        let sent = false;
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (sent) controller.error(new TypeError('terminated'));
              else controller.enqueue(new TextEncoder().encode('he'));
              sent = true;
            }
          })
        );
      }
      if (ranges.length === 2) return Response.redirect('https://cdn.hf.co/file');
      return new Response('llo', { status: 206, headers: { 'content-range': 'bytes 2-4/5' } });
    },
    new AbortController().signal,
    (n) => progress.push(n)
  );
  assert.deepEqual(ranges, [null, 'bytes=2-', 'bytes=2-']);
  assert.deepEqual(progress, [2, 5]);
  assert.ok(await intact(dir, model));
});

test('retry a temporary HTTP error, then restart the file if the server ignores Range', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'test');
  let calls = 0;
  await installModel(
    dir,
    model,
    async (_url, init) => {
      calls++;
      if (calls === 1) return new Response(null, { status: 503 });
      if (calls === 2) return new Response('he');
      assert.equal(new Headers(init?.headers).get('Range'), 'bytes=2-');
      return new Response('hello');
    },
    new AbortController().signal
  );
  assert.equal(calls, 3);
  assert.ok(await intact(dir, model));
});

test('a mismatched range never becomes an installation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dictation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  await assert.rejects(
    installModel(
      join(root, 'test'),
      model,
      async () => {
        return ++calls === 1
          ? new Response('he')
          : new Response('llo', { status: 206, headers: { 'content-range': 'bytes 1-3/5' } });
      },
      new AbortController().signal
    ),
    /wrong part/
  );
  assert.equal(calls, 2);
  assert.deepEqual(await readdir(root), []);
});
