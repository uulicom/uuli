import assert from 'node:assert/strict';
import { test } from 'node:test';
import { streamingParts } from '../src/lib/chats/streaming.ts';
import { answerParts } from '../src/lib/ui/markdown.ts';

test('every snapshot keeps the packing list source out of the live message, including after the closing fence', () => {
  const page =
    '<!doctype html>\r\n<html><title>Lake weekend</title><body><script>test()</script></body></html>';
  const full = 'Here you go.\r\n```html\r\n' + page + '\r\n```\r\nTry **checking** a box.';
  for (let end = 0; end <= full.length; end++) {
    for (const part of streamingParts(full.slice(0, end))) {
      if ('prose' in part) assert.doesNotMatch(part.prose, /<|`|test\(|html/);
    }
  }
  assert.deepEqual(streamingParts(full), [
    { prose: 'Here you go.' },
    { file: 'Web page', title: 'Lake weekend' },
    { prose: 'Try **checking** a box.' }
  ]);
  const saved = answerParts(full)[1];
  assert.ok('page' in saved && saved.page === page.replace(/\r/g, ''));
});

test('files, artwork and ordinary chat stay distinct while the model writes', () => {
  assert.deepEqual(streamingParts('Try `git status`.'), [{ prose: 'Try `git status`.' }]);
  assert.deepEqual(streamingParts('~~~csv\nx,y\n~~~\nNext\n    ```\n<svg><title>Map</title>'), [
    { file: 'File', title: '' },
    { prose: 'Next' },
    { file: 'Drawing', title: 'Map' }
  ]);
  assert.deepEqual(streamingParts('````md\n```html\nsecret\n```\nmore\n````\nDone'), [
    { file: 'File', title: '' },
    { prose: 'Done' }
  ]);
  assert.deepEqual(streamingParts('<html><title>Trip</title><body>'), [
    { file: 'Web page', title: 'Trip' }
  ]);
  assert.deepEqual(streamingParts('Tell me more.'), [{ prose: 'Tell me more.' }]);
});

test('raw document prefixes and broken provider fences cannot show a live source dump', () => {
  const draft = 'Here you go.\n<!doctype html>\n<html><script>alert(1)</script>';
  for (let end = 13; end <= draft.length; end++) {
    const parts = streamingParts(draft.slice(0, end));
    for (const part of parts) if ('prose' in part) assert.doesNotMatch(part.prose, /<|alert/);
  }
  assert.deepEqual(streamingParts('~~~text/html\n<html>\n~~~unexpected\nsecret source'), [
    { file: 'Web page', title: '' }
  ]);
});
