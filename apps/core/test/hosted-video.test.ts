import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { hostedVideos } from '../src/lib/chats/hosted-video.ts';

useThrowawayHome('clip-playback', { scan: true, closeMemory: true });
const { checkedVideo, keepVideo, readVideo, releaseVideo, checkSpace, VideoSpaceError, allowAuto } =
  await import('../src/lib/server/ai/video-download.ts');
const { playHostedVideo } = await import('../src/lib/server/ai/page.ts');
const clip = 'https://files.example/demo.mp4?signature=fake&part=2';
const link = (url: string, viewer = 'view.example') =>
  '[Watch](https://' + viewer + '/media#' + Buffer.from(url).toString('base64url') + ')';

test('direct, signed and wrapped links use the file destination and preserve query strings', async () => {
  const result = [{ source: 'files.example', address: clip }];
  for (const text of [
    clip,
    '[Watch the video](' + clip + ')',
    'Watch ' + clip + '.',
    link(clip),
    link(clip, 'other.example'),
    link(clip) + ' ' + clip
  ]) {
    assert.deepEqual(hostedVideos(text), result);
  }
  assert.deepEqual(hostedVideos('[Video](https://storage.example/fetch?signature=example)'), [
    { source: 'storage.example', address: 'https://storage.example/fetch?signature=example' }
  ]);
  const files = ['a.MP4', 'b.MOV', 'c.webm', 'd.m4v', 'e.mov'].map(
    (name) => 'https://cdn.example/' + name
  );
  assert.deepEqual(
    hostedVideos(files.join('\n')).map((c) => c.address),
    files.slice(0, 4)
  );
  assert.equal(
    await playHostedVideo(link(clip), 0, new AbortController().signal, 'files.example'),
    null
  );
});
test('non-video links, code examples and unsafe destinations never get play controls', () => {
  for (const bad of [
    'http://files.example/demo.mp4',
    'https://127.0.0.1/film.mp4',
    'https://[::1]/clip.mp4',
    'https://home.local/clip.mp4',
    'https://localhost/a.mp4',
    'https://files.example:8443/film.mp4',
    'https://user@files.example/clip.mov',
    'https://host.example/page?q=clip.mp4',
    'https://host.example/film.mp4.html',
    'https://host.example/player',
    '[Video](https://host.example/clip.html)',
    '[Video](https://host.example/media#broken)',
    '\x60' + clip + '\x60',
    '\x60\x60\x60\n' + clip + '\n\x60\x60\x60'
  ]) {
    assert.deepEqual(hostedVideos(bad), [], bad);
    assert.deepEqual(hostedVideos(link(bad)), [], bad);
  }
});

const bytes = Buffer.from('000000106674797069736f6d00000000', 'hex');
function response(
  status = 200,
  mime = 'video/mp4',
  length: number | null = bytes.length,
  body = bytes
) {
  return Object.assign(Readable.from([body.subarray(0, 6), body.subarray(6)]), {
    statusCode: status,
    headers: {
      'content-type': mime,
      ...(length !== null ? { 'content-length': String(length) } : {})
    }
  }) as unknown as IncomingMessage;
}
test('only complete, verified video containers matching the response reach the player', async () => {
  for (const [header, type] of [
    ['000000106674797069736f6d00000000', 'video/mp4'],
    ['00000010667479704d34562000000000', 'video/mp4'],
    ['00000010667479707174202000000000', 'video/quicktime'],
    ['1a45dfa3004282847765626d00000000', 'video/webm']
  ]) {
    const data = Buffer.from(header, 'hex');
    for (const res of [
      response(200, type, data.length, data),
      response(200, 'application/octet-stream', null, data)
    ]) {
      const saved = await checkedVideo(res);
      assert.ok(saved);
      assert.equal(saved.type, type);
      assert.equal(saved.size, data.length);
      const local = Buffer.alloc(data.length);
      await saved.file.read(local, 0, data.length, 0);
      assert.deepEqual(local, data);
      assert.equal((await saved.file.stat()).nlink, 0);
      await saved.file.close();
    }
  }
  for (const bad of [
    response(302),
    response(403),
    response(200, 'text/html'),
    response(200, 'video/webm'),
    response(200, 'video/mp4', 33 * 1024 * 1024),
    response(200, 'video/mp4', 17),
    response(200, 'video/mp4', 16, Buffer.alloc(16)),
    response(200, 'video/mp4', 16, Buffer.alloc(17))
  ]) {
    assert.equal(await checkedVideo(bad), null);
    assert.equal(bad.destroyed, true);
  }
});

test('automatic downloads require affirmative consent before the answer and private mode off', () => {
  assert.equal(allowAuto(10, 11, { privateMode: false }), true);
  for (const since of [0, undefined, null, 11, 12]) assert.equal(allowAuto(since, 11, {}), false);
  assert.equal(allowAuto(10, 11, { privateMode: true }), false);
  assert.equal(allowAuto(10, 11, {}), true);
  assert.equal(allowAuto(10, 11, undefined), false);
});
test('no fixed cap, optional buffer for one transfer, hard stop when the file cannot fit', async () => {
  const big = 2 ** 31;
  checkSpace(big + 256_000_000, big, 0, 0);
  assert.throws(() => checkSpace(big, big, 0, 0), VideoSpaceError);
  checkSpace(big, big, 0, 0, true);
  assert.throws(() => checkSpace(big - 1, big, 0, 0, true), {
    space: { available: big - 1, total: big, missing: 1 }
  });
  const free = async () => 100;
  await assert.rejects(checkedVideo(response(), {}, free), VideoSpaceError);
  const saved = await checkedVideo(response(), { override: true }, free);
  assert.ok(saved);
  await saved.file.close();
  await assert.rejects(checkedVideo(response(), {}, free), VideoSpaceError);
  await assert.rejects(
    checkedVideo(response(200, 'video/mp4', null), { override: true }, async () => 15),
    VideoSpaceError
  );
});
test('larger chunked clips report progress and serve independent local ranges until closed', async () => {
  const chunk = Buffer.alloc(1024 * 1024);
  const res = Object.assign(Readable.from([bytes, ...Array(33).fill(chunk)]), {
    statusCode: 200,
    headers: {}
  }) as unknown as IncomingMessage;
  let last = 0;
  const saved = await checkedVideo(res, {
    progress(n, total) {
      assert.ok(n > last);
      last = n;
      assert.equal(total, null);
    }
  });
  assert.ok(saved);
  assert.equal(last, 33 * chunk.length + 16);
  const id = keepVideo('card', saved);
  assert.equal(readVideo('wrong', id, null), null);
  const a = readVideo('card', id, 'bytes=0-1')!;
  const b = readVideo('card', id, 'bytes=4-7')!;
  assert.equal(a.status, 206);
  assert.equal(a.headers.get('content-range'), 'bytes 0-1/' + last);
  assert.equal(await b.text(), 'ftyp');
  assert.deepEqual(Buffer.from(await a.arrayBuffer()), bytes.subarray(0, 2));
  for (const range of ['bytes=-4', 'bytes=' + (last - 4) + '-'])
    assert.equal((await readVideo('card', id, range)!.arrayBuffer()).byteLength, 4);
  for (const range of ['bytes=2-1', 'bytes=' + last + '-', 'bytes=-0', 'bytes=-', 'bytes=1-2,3-4'])
    assert.equal(readVideo('card', id, range)?.status, 416);
  await releaseVideo('card', id);
  assert.equal(readVideo('card', id, null), null);
  assert.equal(saved.file.fd, -1);
});
