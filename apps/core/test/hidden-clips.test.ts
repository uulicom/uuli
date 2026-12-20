import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hidePlayer } from '../src/lib/chats/hidden-clips.ts';
import { openClips } from '../src/lib/chats/video-frames.ts';

function local(chat: string, line: number) {
  const url = '/api/chats/' + chat + '/video/' + line + '/0?clip=sample';
  const clip = { chat, url, source: 'example.org' };
  openClips.set(url, clip);
  return clip;
}

test('hide keeps an existing local clip for questions and expires it within an hour', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const head = t.mock.method(globalThis, 'fetch', async () => new Response(null));
  const clip = local('one', 1);
  const remove = () => openClips.delete(clip.url);
  hidePlayer(clip, remove);
  assert.equal(head.mock.calls.length, 1);
  const [url, options] = head.mock.calls[0].arguments;
  assert.equal(url, clip.url);
  assert.equal(options?.method, 'HEAD');
  assert.equal(options?.mode, 'same-origin');
  assert.equal(options?.redirect, 'error');
  t.mock.timers.tick(3599999);
  assert.equal(openClips.get(clip.url), clip);
  t.mock.timers.tick(1);
  assert.equal(openClips.has(clip.url), false);
  assert.throws(() => hidePlayer(clip, remove));
  assert.equal(head.mock.calls.length, 1);
});

test('only the oldest hidden clip in this chat is removed and replay cancels expiry', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async () => new Response(null));
  const other = local('other', 1);
  const playing = local('one', 2);
  const first = local('one', 3);
  for (const clip of [other, first, local('one', 4), local('one', 5), local('one', 6)])
    hidePlayer(clip, () => openClips.delete(clip.url));
  assert.equal(openClips.has(other.url), true);
  assert.equal(openClips.has(first.url), false);
  assert.equal(openClips.size, 5);
  const resume = hidePlayer(playing, () => openClips.delete(playing.url));
  resume();
  t.mock.timers.tick(3600000);
  assert.deepEqual([...openClips.values()], [playing]);
  openClips.delete(playing.url);
});

test('expired local tickets disappear without retrying the host or removing a reopened clip', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const head = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const stale = local('one', 7);
  const reopened = local('one', 8);
  hidePlayer(stale, () => openClips.delete(stale.url));
  const resume = hidePlayer(reopened, () => openClips.delete(reopened.url));
  resume();
  await new Promise<void>((done) => setImmediate(done));
  assert.deepEqual([...openClips.values()], [reopened]);
  assert.equal(head.mock.calls.length, 2);
  openClips.delete(reopened.url);
});
