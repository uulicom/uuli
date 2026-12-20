import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asksForFrames,
  frameLabel,
  frameTimes,
  FrameTimeError
} from '../src/lib/chats/video-frames.ts';

test('an overview includes the opening and closing shots even in an hour of footage', () => {
  const times = frameTimes(3600);
  assert.equal(times.length, 6);
  assert.ok(times[0] <= 0.25 && times[5] >= 3599.75);
  assert.deepEqual(frameTimes(30, 'Describe this 30 second clip.'), frameTimes(30));
  assert.match(frameLabel('Describe the video.'), /across the clip/);
});

test('an explicit timestamp shares one frame, including the first frame', () => {
  for (const [time, expected] of [
    ['0:00', 0],
    ['30:00.5', 1800.5],
    ['1:04:32', 3872],
    ['85 seconds', 85],
    ['2.5 minutes', 150]
  ] as const) {
    const q = 'What happens at ' + time + ' in this video?';
    assert.ok(asksForFrames(q));
    assert.deepEqual(frameTimes(4000, q), [expected]);
    assert.match(frameLabel(q), /1 video frame at/);
  }
  assert.equal(asksForFrames('What changes in this video at 1:23? Do not send frames.'), false);
});

test('a range concentrates all six frames on a short event without adding images', () => {
  for (const range of [
    '30:00–30:01',
    'from 0:30:00 to 0:30:01',
    'between 30:00 and 30:01',
    '1800s-1801s',
    '1800-1801 seconds',
    'between 1800 and 1801 seconds'
  ]) {
    const q = 'Inspect this video ' + range;
    const times = frameTimes(3600, q);
    assert.equal(times.length, 6);
    assert.ok(
      times.every((t, i) => t >= 1800 && t < 1801 && (!i || t > times[i - 1])),
      range
    );
    assert.ok(times.some((t) => t >= 1800.3 && t < 1800.7));
    assert.match(frameLabel(q), /6 video frames from 30:00 to 30:01/);
  }
  assert.ok(frameTimes(3600, 'last 2 minutes').every((t) => t > 3480));
  assert.ok(frameTimes(3600, '5 to 10 minutes').every((t) => t > 300 && t < 600));
  assert.ok(frameTimes(3600, 'first 5 seconds').every((t) => t < 5));
  assert.ok(frameTimes(3600, 'last 5 seconds').every((t) => t > 3595));
});

test('ambiguous, invalid or out-of-bounds timestamps never fall back to the whole clip', () => {
  for (const range of [
    '1:90',
    '30:00:99',
    '1:00-0:30',
    '0:00-0:00',
    '0:01-2:15',
    '0:00 and 0:30 and 0:45',
    '2:00',
    'at -10s',
    'first 0s',
    'last 150 seconds'
  ])
    assert.throws(() => frameTimes(120, 'Describe this video ' + range), FrameTimeError, range);
});
