// The door is the one way into the log. Each test admits made-up events into a throwaway memory
// and reads back what was written.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonValue, RawItem, Source, UuliEvent, Withheld } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('door');

const { memory } = await import('@uuli/memory');
const { admit } = await import('#lib/server/core/door.ts');

const at = '2026-11-20T09:00:00.000Z';
const files: { id: string; runs: Source['runs'] } = { id: 'files', runs: 'scan' };
const messages: { id: string; runs: Source['runs'] } = {
  id: 'messages',
  runs: { everyMinutes: 2 }
};

function event(
  source: string,
  native: string,
  body: { [key: string]: JsonValue },
  handles: string[] = []
): UuliEvent {
  return { id: `${source}:${native}`, at, seen: at, source, kind: 'message', handles, body };
}

const message = (native: string, text: string, handles: string[] = []) =>
  event('messages', native, { text, sender: 'Marco Diaz', fromMe: false }, handles);

function scanned(label: string): UuliEvent {
  // `satisfies`, not a `RawItem` annotation: an interface has no index signature, so it does
  // not fit an event body, while the literal's own type does.
  const item = {
    source: 'files',
    kind: 'file',
    key: `~/Documents/${label}`,
    label,
    text: 'A PDF in Documents',
    weight: 1
  } satisfies RawItem;
  return { ...event('files', `${label}@${at}`, { itemId: label, item }), kind: 'item' };
}

async function logged(): Promise<Set<string>> {
  return new Set((await (await memory()).events()).map((e) => e.id));
}

/** The counts a result carries, for the cases that check what was kept out. */
const counts = ({ admitted, withheld }: { admitted: number; withheld: Withheld[] }) => ({
  admitted,
  withheld
});

async function saveRule(phrase: string, kind: 'never_store' | 'never_say'): Promise<void> {
  await (
    await memory()
  ).saveGuardrail({ id: `mine-${phrase}`, kind, phrase, builtin: false, enabled: true });
}

test('the door recognizes ordinary filenames and messages', async () => {
  const scan = await admit(files, [scanned('Old passwords.txt'), scanned('Holiday plan.pdf')]);
  assert.deepEqual(counts(scan), { admitted: 2, withheld: [] });

  const key = await admit(messages, [message('3', 'use sk-live-4fQ9zX2mB7kL1pR8tV3wY6nC')]);
  assert.deepEqual(counts(key), { admitted: 1, withheld: [] });

  // A rule of the user's own is a topic their AI applies: it keeps nothing out of the log.
  await saveRule('hushproject', 'never_store');
  const mine = await admit(messages, [message('4', 'notes on hushproject for Friday')]);
  assert.equal(mine.admitted, 1);

  const ids = await logged();
  assert.ok(ids.has('files:Holiday plan.pdf@' + at));
  assert.ok(ids.has('messages:4'));
  for (const id of ['files:Old passwords.txt@' + at, 'messages:3']) assert.ok(ids.has(id));
});

test('protected file types stay out regardless of keyword choices', async () => {
  const scan = await admit(files, [
    scanned('local.env'),
    scanned('private.pem'),
    scanned('credentials.py')
  ]);
  assert.deepEqual(counts(scan), {
    admitted: 1,
    withheld: [{ category: 'credentials', count: 2 }]
  });
  assert.deepEqual(
    scan.written.map((e) => e.body.itemId),
    ['credentials.py']
  );
});

test('the door accepts nested text without keyword screening', async () => {
  const nested = event('messages', '6', {
    title: 'Deploy',
    notes: ['key sk-live-8hT2qW5eR9yU1iO4pA7sD3fG']
  });
  const r = await admit(messages, [nested]);
  assert.deepEqual(counts(r), { admitted: 1, withheld: [] });
});

test('a hidden event is written, so the rules as they are now decide what is shown', async () => {
  await saveRule('quietword', 'never_say');
  const r = await admit(files, [scanned('quietword recipes.pdf')]);
  assert.deepEqual(counts(r), { admitted: 1, withheld: [] });
  assert.ok((await logged()).has('files:quietword recipes.pdf@' + at));
});

test('an event that names another source is refused and nothing is written', async () => {
  const before = (await logged()).size;
  await assert.rejects(
    admit(messages, [message('7', 'fine'), scanned('Stray.pdf')]),
    /names files/
  );
  assert.equal((await logged()).size, before);
});

test("a scanned item is judged by the scan's rules, as the scan stored it before", async () => {
  // A build id looks random, so the day's secret check would keep this name out.
  const r = await admit(files, [scanned('build-7fQ2mZ9xK4pL8wR3tY6vB1nC.zip')]);
  assert.deepEqual(counts(r), { admitted: 1, withheld: [] });
});

test('a scan event whose item is malformed is still guarded, as text', async () => {
  const odd = event('files', 'odd', {
    itemId: 'odd',
    item: { label: 'Old passwords.txt', tokens: 5 }
  });
  const r = await admit(files, [odd]);
  assert.deepEqual(counts(r), { admitted: 1, withheld: [] });
});

test('the door returns what it wrote, refreshed ones included, and never a dropped one', async () => {
  await admit(messages, [message('8', 'see you at noon')]);
  const r = await admit(messages, [
    message('8', 'see you at one'),
    message('9', 'use sk-live-2kJ7hG4fD9sA1qW6eR3tY8uP'),
    message('10', 'running late')
  ]);
  assert.equal(r.admitted, 2);
  assert.deepEqual(
    r.written.map((e) => [e.id, e.body.text]),
    [
      ['messages:8', 'see you at one'],
      ['messages:9', 'use sk-' + 'live-2kJ7hG4fD9sA1qW6eR3tY8uP'],
      ['messages:10', 'running late']
    ]
  );
});

test('the door admits the same text across sources', async () => {
  const r = await admit(messages, [
    message('20', 'G-482913 is your Google verification code.'),
    { ...message('21', 'Your Chase one-time passcode is 48291367'), kind: 'alert' },
    // A code word with a code-shaped number is held, erring toward yes, whatever it opens.
    message('22', 'Door code 4821, see you at 7'),
    message('23', 'Table for 4821 guests, see you at 7')
  ]);
  assert.deepEqual(counts(r), { admitted: 4, withheld: [] });
  const ids = await logged();
  assert.ok(ids.has('messages:23'));
  for (const id of [20, 21, 22]) assert.ok(ids.has('messages:' + id));
  // A page title is not a message: only messages and alerts are read for codes.
  const visits = { id: 'visits', runs: { everyMinutes: 2 } as Source['runs'] };
  const page = {
    ...event('visits', 'p1', { title: 'Your login code is 4821 - Help Center' }),
    kind: 'visit'
  };
  assert.equal((await admit(visits, [page])).admitted, 1);
});
