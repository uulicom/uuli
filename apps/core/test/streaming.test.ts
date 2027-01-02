import assert from 'node:assert/strict';
import { test } from 'node:test';
import { streamingParts } from '../src/lib/chats/streaming.ts';
import { answerParts, renderMarkdown, streamingMarkdown } from '../src/lib/ui/markdown.ts';

test('a ChatGPT preview never exposes its local path while streaming or after reload', () => {
  const tag =
    '\uE200visualize\uE202{"path":"/Users/example/demo.html","title":"https://example.org"}\uE201';
  const stream = streamingMarkdown();
  for (let i = 1; i <= tag.length; i++) {
    assert.doesNotMatch(
      JSON.stringify(stream(tag.slice(0, i))),
      /[\uE200-\uE202]|visualize|Users|example/
    );
  }
  const reply = 'Before\n\n' + tag + '\n\nAfter';
  for (const parts of [stream(reply, true), answerParts(reply)]) {
    assert.match(JSON.stringify(parts), /Before.*Preview unavailable.*After/);
    assert.doesNotMatch(JSON.stringify(parts), /Users|example|href|visualize/);
  }
  assert.match(JSON.stringify(answerParts('```text\n' + tag + '\n```')), /visualize/);
});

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

test('a live table waits for its rule and complete rows, including across trimmed snapshots', () => {
  const render = streamingMarkdown();
  const intro = '## Settings\n\n';
  const header = '| Mac | Phone |\n|---|:--:|';
  const prefix = [{ html: '<h3>Settings</h3>' }];
  for (let end = 1; end < header.indexOf(':--:') + 3; end++) {
    assert.deepEqual(render((intro + header.slice(0, end)).trimEnd()), prefix);
  }
  const table = { header: '<th>Mac</th><th>Phone</th>', rows: [] as string[] };
  const base = intro + header;
  assert.deepEqual(render(base), [...prefix, table]);
  const row = '| **On** | <off> |';
  for (let end = 1; end < row.length; end++) {
    assert.deepEqual(render(base + '\n' + row.slice(0, end)), [...prefix, table]);
  }
  const first = base + '\n' + row;
  table.rows.push('<td><strong>On</strong></td><td>&lt;off&gt;</td>');
  assert.deepEqual(render(first), [...prefix, table]);
  assert.deepEqual(render(first + '\n| short |'), [...prefix, table]);
  table.rows.push('<td>short</td><td></td>');
  assert.deepEqual(render(first + '\n| short |', true), [...prefix, table]);
  assert.deepEqual(render(first + '\n| short |\n\nNext'), [
    ...prefix,
    table,
    { html: '<p>Next</p>' }
  ]);
  assert.deepEqual(render('Replacement'), [{ html: '<p>Replacement</p>' }]);
});

test('live prose keeps list structure and formatting when snapshots change', () => {
  const render = streamingMarkdown();
  const prose =
    'First\nline\n\n3. **Third**\n\n   More\n   - nested\n\n4. Fourth\n\n# Heading\n> quote\n\nLast';
  for (let i = 1; i <= prose.length; i++) {
    const text = prose.slice(0, i);
    assert.equal(
      render(text)
        .map((block) => 'html' in block && block.html)
        .join(''),
      renderMarkdown(text)
    );
  }
  assert.deepEqual(render('A | B\n--- | ---\nx'), [{ header: '<th>A</th><th>B</th>', rows: [] }]);
  assert.deepEqual(render('A | B\n--- | ---\nx | y\n\nDone'), [
    { header: '<th>A</th><th>B</th>', rows: ['<td>x</td><td>y</td>'] },
    { html: '<p>Done</p>' }
  ]);
});
