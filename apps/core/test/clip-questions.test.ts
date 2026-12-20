import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksForFrames, frameTimes } from '../src/lib/chats/video-frames.ts';

test('include samples for a direct question, never for generation or a link request', () => {
  for (const q of [
    'What is in the video we just downloaded?',
    'Describe the clip.',
    'What happens in this video?',
    'What happens in the video we just downloaded? Compare the beginning and end. No more generation.'
  ])
    assert.equal(asksForFrames(q), true);
  for (const q of [
    'Generate a new video',
    'What is the video download link?',
    'Describe the chart without the video',
    'Review another video',
    'What happens in the clip? Do not send frames.',
    'What is the link to the video?',
    'What is the duration of the clip?'
  ])
    assert.equal(asksForFrames(q), false);
  const times = frameTimes(2);
  assert.equal(times.length, 6);
  assert.ok(times[0] > 0 && times[5] < 2 && times[0] < times[5]);
  assert.throws(() => frameTimes(Infinity));
});
