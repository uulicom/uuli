import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('speech-upgrade');
const { memory, uuliHome } = await import('@uuli/memory');
const models = await import('@uuli/models');
const platform = await import('@uuli/platform');
const homes = await import('../src/lib/server/homes.ts');

test(
  'desktop upgrades share a verified profile download with Settings and live speech',
  { timeout: 30000 },
  async (t) => {
    const mem = await memory();
    const id = 'parakeet-v2';
    const root = join(uuliHome(), 'dictation-models');
    const target = join(root, id);
    const fake = {
      repo: 'example/voice',
      rev: 'abc',
      files: [['weights', 5, createHash('sha256').update('hello').digest('hex')]]
    };
    let sandbox = true,
      sample = false,
      scratch = false;
    t.mock.module('@uuli/platform', { exports: { ...platform, isSandboxed: () => sandbox } });
    t.mock.module('../src/lib/server/homes.ts', {
      exports: {
        ...homes,
        readHome: () => (scratch ? null : homedir()),
        windowsSample: () => sample
      }
    });
    t.mock.module('@uuli/models', {
      exports: {
        ...models,
        usesPacks: () => true,
        dictationFiles: {
          ...models.dictationFiles,
          [id]: fake,
          'whisper-tiny': fake,
          'parakeet-v3': fake
        },
        prepareSpeech: async () => {},
        transcribe: async () => 'Hello'
      }
    });
    const { modelStatus, changeModel, prepareDefaultDictation, selectedSpeechModel } =
      await import('../src/lib/server/ai/dictation-models.ts');
    const { POST: pill } = await import('../src/routes/api/pill/+server.ts');
    const { POST: listen } = await import('../src/routes/api/listen/+server.ts');
    const { POST: settings } = await import('../src/routes/api/listen/models/+server.ts');
    const press = (action = 'prepare-speech') =>
      pill({
        request: new Request('http://localhost/api/pill', {
          method: 'POST',
          body: JSON.stringify({ action })
        })
      } as never);
    const speak = () => {
      const url = new URL('http://localhost/api/listen?mode=dictation');
      return listen({
        url,
        request: new Request(url, { method: 'POST', body: new Float32Array(16000).buffer })
      } as never);
    };
    async function finish() {
      for (let i = 0; i < 300; i++) {
        const state = await modelStatus();
        if (!state.progress) return state;
        await wait(10);
      }
      throw Error('Speech download did not settle');
    }
    let offline = false;
    let reply = Promise.withResolvers<void>();
    let started = Promise.withResolvers<void>();
    const hosts: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      const [row] = await mem.egress({ limit: 1 });
      assert.equal(row.purpose, 'fetch');
      assert.equal(row.to, url.hostname);
      assert.equal(row.model, id);
      hosts.push(url.hostname);
      if (offline) return new Response(null, { status: 404 });
      started.resolve();
      await reply.promise;
      init.signal?.throwIfAborted();
      return new Response('hello');
    });
    for (const flags of [
      [true, false, false],
      [false, true, false],
      [false, false, true]
    ]) {
      [sandbox, sample, scratch] = flags;
      assert.equal((await modelStatus()).canDownload, false);
      await prepareDefaultDictation();
      assert.ok(await changeModel('download', id));
    }
    scratch = false;
    assert.equal((await modelStatus()).canDownload, true);
    assert.equal(hosts.length, 0);
    await mkdir(join(root, '.partial-ABC123'), { recursive: true });
    await Promise.all([prepareDefaultDictation(), prepareDefaultDictation()]);
    await started.promise;
    assert.equal(await changeModel('download', id), undefined);
    const pending = await modelStatus();
    assert.equal(pending.progress?.id, id);
    assert.equal(pending.issue, '');
    assert.equal(pending.models.find((m) => m.id === id)?.bundled, false);
    for (const response of await Promise.all([press(), speak()])) {
      assert.equal(response.status, 202);
      const result = await response.json();
      assert.equal(result.downloading, true);
      assert.equal(result.total, 5);
      assert.equal(result.bytes, 0);
      assert.match(result.message, /voice setup/);
    }
    assert.equal((await (await press('speech-progress')).json()).total, 5);
    reply.resolve();
    assert.equal((await finish()).issue, '');
    assert.deepEqual(await readdir(root), [id]);
    assert.equal(await (await press('speech-progress')).json(), null);
    assert.equal((await selectedSpeechModel()).path, target);
    assert.equal((await (await speak()).json()).text, 'Hello');
    await prepareDefaultDictation();
    assert.deepEqual(hosts, ['huggingface.co']);
    await rm(target, { recursive: true });
    await mem.setSetting('dictationModel', { id });
    offline = true;
    await prepareDefaultDictation();
    const failed = await finish();
    assert.match(failed.issue, /could not be installed/);
    assert.ok(failed.models.some((m) => m.id === id && !m.bundled && !m.installed));
    assert.deepEqual(hosts.splice(1), ['huggingface.co', 'models.uuli.com']);
    offline = false;
    assert.equal((await press()).status, 202);
    assert.equal((await finish()).issue, '');
    assert.equal(await readFile(join(target, 'weights'), 'utf8'), 'hello');
    await rm(target, { recursive: true });
    reply = Promise.withResolvers<void>();
    started = Promise.withResolvers<void>();
    await settings({
      request: new Request('http://localhost/api/listen/models', {
        method: 'POST',
        body: JSON.stringify({ action: 'prepare' })
      })
    } as never);
    await started.promise;
    assert.equal(await changeModel('select', 'base-en'), undefined);
    reply.resolve();
    assert.equal((await finish()).selected, 'base-en');
    assert.deepEqual(await readdir(root), []);
    const count = hosts.length;
    for (const other of ['base-en', 'parakeet-v3', 'whisper-tiny']) {
      const saved = { id: other, language: other === 'whisper-tiny' ? 'es' : 'en' };
      if (other !== 'base-en') {
        await mkdir(join(root, other));
        await writeFile(join(root, other, 'weights'), 'hello');
      }
      await mem.setSetting('dictationModel', saved);
      await prepareDefaultDictation();
      assert.deepEqual(await mem.getSetting('dictationModel'), saved);
      assert.ok((await modelStatus()).models.some((m) => m.id === other && m.installed));
      if (other !== 'base-en') assert.equal((await selectedSpeechModel()).language, saved.language);
    }
    assert.equal(hosts.length, count);
  }
);
