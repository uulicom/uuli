import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ensureVoiceConfig, fetchPinned } from '../scripts/voice-download.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const raw =
  'weights_path: hf://model\nweights_path_without_voice_cloning: hf://other\n  tokenizer_path: hf://tokenizer\n';
const local = 'weights_path: model.safetensors\n  tokenizer_path: tokenizer.json\n';
const pin = { url: 'https://example.test/english.yaml', sha256: hash(raw) };
const noWait = async () => {};
function file(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-voice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'english.yaml');
}

test('a verified shipping config needs no network, even when GitHub is unavailable', async (t) => {
  const path = file(t);
  writeFileSync(path, local);
  await ensureVoiceConfig(path, async () => assert.fail('unexpected download'), hash(local));
  assert.equal(readFileSync(path, 'utf8'), local);
});

test('a clean setup retries a 503 and a disconnect, then checks and localizes the config', async (t) => {
  const path = file(t);
  let calls = 0;
  const delays: number[] = [];
  const request = async () => {
    calls++;
    if (calls === 1) return new Response('Backend.max_conn reached', { status: 503 });
    if (calls === 2) throw Error('connection reset');
    return new Response(raw);
  };
  await ensureVoiceConfig(
    path,
    () =>
      fetchPinned('config', pin, {}, request, async (ms) => {
        delays.push(ms);
      }),
    hash(local)
  );
  assert.deepEqual(delays, [2000, 4000]);
  assert.equal(readFileSync(path, 'utf8'), local);
});

test('reject a changed download or wrong local pin before replacing a stale config', async (t) => {
  const path = file(t);
  writeFileSync(path, 'stale');
  let calls = 0;
  const changed = async () => {
    calls++;
    return new Response(raw + 'unexpected');
  };
  await assert.rejects(
    ensureVoiceConfig(path, () => fetchPinned('config', pin, {}, changed, noWait), hash(local)),
    /not the pinned file/
  );
  assert.equal(calls, 1);
  await assert.rejects(
    ensureVoiceConfig(path, async () => Buffer.from(raw), hash('wrong')),
    /runtime.json/
  );
  assert.equal(readFileSync(path, 'utf8'), 'stale');
  await ensureVoiceConfig(path, async () => Buffer.from(raw), hash(local));
  assert.equal(readFileSync(path, 'utf8'), local);
});

test('stop after three transient responses and never retry permanent HTTP errors', async () => {
  for (const status of [408, 429, 500, 502, 503, 504, 401, 403, 404]) {
    let calls = 0;
    const request = async () => {
      calls++;
      return new Response(null, { status });
    };
    await assert.rejects(
      fetchPinned('config', pin, {}, request, noWait),
      new RegExp(String(status))
    );
    assert.equal(calls, [401, 403, 404].includes(status) ? 1 : 3);
  }
});
