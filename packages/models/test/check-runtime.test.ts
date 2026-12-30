import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { checkModelHosts } from '../src/model-files.ts';
import { dictationFiles } from '../src/dictation-files.ts';
import { checkPublic, checkSources, pinned } from '../scripts/check-runtime.ts';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const body = 'abc';
const sha256 = createHash('sha256').update(body).digest('hex');
function example() {
  const m = structuredClone(pinned);
  for (const pack of Object.values(m.packs)) {
    pack.bytes = body.length;
    pack.sha256 = sha256;
  }
  return m;
}

test('the release verifies every pinned archive, rejecting redirects', async (t) => {
  const m = example();
  const dir = mkdtempSync(join(tmpdir(), 'model-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archives = new Map<string, Uint8Array>();
  for (const [name, pack] of Object.entries(m.packs)) {
    const path = name + '/test/weights';
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    const archive = execFileSync('/usr/bin/tar', ['-czf', '-', '-C', dir, path], {
      env: { COPYFILE_DISABLE: '1' }
    });
    pack.files = [{ path, bytes: body.length, sha256 }];
    pack.bytes = archive.length;
    pack.sha256 = createHash('sha256').update(archive).digest('hex');
    archives.set(m.baseUrl + pack.path, new Uint8Array(archive));
  }
  const urls: string[] = [];
  await checkPublic(m, async (url, options) => {
    assert.equal(options?.redirect, 'error');
    urls.push(String(url));
    return urls.length === 1
      ? Response.json(m)
      : new Response(new Uint8Array(archives.get(String(url))!));
  });
  assert.deepEqual(urls, [
    m.baseUrl + 'manifest-v2.json',
    ...Object.values(m.packs).map((p) => m.baseUrl + p.path)
  ]);
  m.packs.search.files[0].sha256 = '0'.repeat(64);
  await assert.rejects(
    checkPublic(m, async (url) =>
      String(url).endsWith('.json')
        ? Response.json(m)
        : new Response(new Uint8Array(archives.get(String(url))!))
    ),
    /Invalid model files/
  );
});

test('a missing pack or an unapproved host or path stops before any request', async () => {
  for (const change of [
    (m: typeof pinned) => delete m.packs.decima,
    (m: typeof pinned) => delete m.packs.voice,
    (m: typeof pinned) => (m.baseUrl = 'https://other.example/'),
    (m: typeof pinned) => (m.packs.search.path = '../search/v1.tar.gz')
  ]) {
    const m = example();
    change(m);
    await assert.rejects(
      checkPublic(m, async () => assert.fail('unexpected fetch')),
      /Invalid model pin|Unexpected model manifest/
    );
  }
});

test('a stale public manifest cannot override the app pins', async () => {
  const m = example();
  await assert.rejects(
    checkPublic(m, async () => Response.json(pinned)),
    /manifest differs/
  );
});

test('unavailable, short, substituted and oversized packs block the draft', async () => {
  for (const bad of [
    new Response(null, { status: 404 }),
    new Response('ab'),
    new Response('xyz'),
    new Response('abcd')
  ]) {
    const m = example();
    await assert.rejects(
      checkPublic(m, async (url) => (String(url).endsWith('.json') ? Response.json(m) : bad)),
      /unavailable|Interrupted|Invalid model download|Oversized/
    );
  }
});

test('changed or new model files require publishing a fresh pin', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-pins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const m = example();
  for (const pack of Object.values(m.packs)) {
    for (const f of pack.files) {
      if (!f.path.includes('/') || f.path.startsWith('licenses/')) continue;
      const path = join(root, f.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
      f.bytes = body.length;
      f.sha256 = sha256;
    }
  }
  await checkSources(root, m);
  const dir = join(root, 'pocket-tts/model');
  writeFileSync(join(dir, 'english.yaml'), 'xyz');
  await assert.rejects(checkSources(root, m), /new voice pack/);
  writeFileSync(join(dir, 'english.yaml'), body);
  writeFileSync(join(dir, 'extra.json'), body);
  await assert.rejects(checkSources(root, m), /new voice pack/);
});

test('each default speech file needs a reachable pinned source or mirror', async () => {
  const model = dictationFiles['parakeet-v2'];
  let requests = 0;
  await checkModelHosts(model, async (url, options) => {
    requests++;
    assert.equal(options?.redirect, 'manual');
    assert.match(new Headers(options?.headers).get('range')!, /^bytes=\d+-$/);
    if (String(url).startsWith('https://huggingface.co/'))
      return new Response(null, { status: 404 });
    const size = model.files.find(([, , digest]) => String(url).endsWith(digest))![1];
    return new Response('x', {
      status: 206,
      headers: { 'content-range': 'bytes ' + (size - 1) + '-' + (size - 1) + '/' + size }
    });
  });
  assert.equal(requests, 2 * model.files.length);
  await assert.rejects(
    checkModelHosts(model, async () => new Response(null, { status: 404 })),
    /No download available/
  );
});
