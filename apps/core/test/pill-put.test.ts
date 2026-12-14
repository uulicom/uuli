// The pill's "Put it in", on the page's side: it pastes only on the user's click, only while the
// app the answer is about is still the one in front, and never for an ask the user cleared.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { pasteNote } from '../src/routes/panel/paste.ts';
import { Asks, pasteThroughPill, putNote, whyNotPut } from '../src/routes/pill/put.ts';

const NOTES = { app: 'Notes', bundle: 'com.example.notes' };
const front = (bundle: string, own = false) => ({ app: 'An app', bundle, own });

test('Put it in is refused once another app is in front, and says how to go on', () => {
  assert.equal(whyNotPut(front('com.example.notes'), NOTES), null);
  for (const now of [front('com.example.mail'), front('ai.uuli.desktop', true), null]) {
    const why = whyNotPut(now, NOTES);
    assert.match(why ?? '', /Go back to Notes/);
    assert.match(why ?? '', /Copy/);
  }
  // With no app noted there is nowhere to put it.
  assert.ok(whyNotPut(front('com.example.notes'), {}));
});

test('an answer that comes back after the pill was cleared, or after a newer ask, is not the current one', () => {
  const asks = new Asks();
  const first = asks.start();
  assert.equal(first(), true);
  asks.clear();
  assert.equal(first(), false, 'cleared with Escape');
  const second = asks.start();
  const third = asks.start();
  assert.equal(second(), false, 'a newer ask took its place');
  assert.equal(third(), true);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the pill's paste asks the pill's own route, and reads every answer it can give", async () => {
  const sent: { url: string; body: unknown }[] = [];
  let answer: unknown = 'pasted';
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ answer }));
  }) as unknown as typeof fetch;

  assert.equal(
    await pasteThroughPill({ bundle: 'com.example.notes', text: 'On my way' }),
    'pasted'
  );
  assert.deepEqual(sent, [
    {
      url: '/api/pill',
      body: { action: 'insert', bundle: 'com.example.notes', text: 'On my way' }
    }
  ]);
  answer = 'moved-on';
  assert.equal(await pasteThroughPill({ bundle: 'com.example.notes', text: 'x' }), 'moved-on');
  answer = 'no-helper';
  assert.equal(await pasteThroughPill({ bundle: 'com.example.notes', text: 'x' }), 'no-helper');
  assert.match(putNote('no-helper', 'Messages').note, /Command V/);
  answer = 'automation';
  assert.equal(await pasteThroughPill({ bundle: 'com.example.notes', text: 'x' }), 'automation');
  assert.match(
    putNote('automation', 'Messages', 'Uuli Dev').note,
    /Automation.*Uuli Dev.*System Events/
  );
  answer = { unavailable: true, reason: 'Not on this computer.' };
  assert.deepEqual(await pasteThroughPill({ bundle: 'com.example.notes', text: 'x' }), answer);
  answer = 'something-new';
  assert.equal(await pasteThroughPill({ bundle: 'com.example.notes', text: 'x' }), 'failed');
});

test('what the pill says after Put it in', () => {
  assert.deepEqual(putNote('pasted', 'Notes'), pasteNote('pasted', 'darwin', 'Notes'));
  assert.equal(putNote('pasted', 'Notes').ok, true);
  const moved = putNote('moved-on', 'Notes');
  assert.equal(moved.ok, false);
  assert.match(moved.note, /Go back to Notes/);
  const none = putNote('not-a-text-box', 'Notes');
  assert.equal(none.ok, false);
  assert.match(none.note, /no text box/);
  assert.match(none.note, /clipboard/);
  // Every other answer reads as the panel's does.
  assert.match(putNote('denied', 'Notes').note, /Accessibility/);
});

test('the page puts a draft in through the pill route, checks the app first, and drops a cleared ask', () => {
  const page = readFileSync(new URL('../src/routes/pill/+page.svelte', import.meta.url), 'utf8');
  assert.ok(!page.includes('pasteThroughCore'), "never the panel's paste");
  const insert = page.slice(page.indexOf('async function insert('));
  const body = insert.slice(0, insert.indexOf('\n  }\n'));
  assert.ok(
    body.indexOf('whyNotPut(') > 0 &&
      body.indexOf('whyNotPut(') < body.indexOf('pasteThroughPill('),
    'the app is checked before anything is asked of the core'
  );
  // An ask checks it is still the current one after each wait.
  const go = page.slice(page.indexOf('async function go('), page.indexOf('async function decide('));
  const waits = go.match(/await /g)?.length ?? 0;
  const checks = go.match(/if \(!current\(\)\)/g)?.length ?? 0;
  assert.ok(waits > 0 && checks >= waits, `${checks} checks for ${waits} waits`);
});
