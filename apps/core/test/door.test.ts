// The door is the one way into the log. Each test admits made-up events into a throwaway memory
// and reads back what was written.
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import type { JsonValue, RawItem, Source, UuliEvent, Withheld } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('door');

const { memory } = await import('@uuli/memory');
const { admit } = await import('#lib/server/core/door.ts');
const { forgetOneTimeCodes } = await import('#lib/server/codes.ts');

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

test('the door keeps a secret out, from a scan and from the day', async () => {
  const scan = await admit(files, [scanned('Old passwords.txt'), scanned('Holiday plan.pdf')]);
  assert.deepEqual(counts(scan), {
    admitted: 1,
    withheld: [{ category: 'credentials', count: 1 }]
  });

  const key = await admit(messages, [message('3', 'use sk-live-4fQ9zX2mB7kL1pR8tV3wY6nC')]);
  assert.deepEqual(counts(key), { admitted: 0, withheld: [{ category: 'credentials', count: 1 }] });

  // A rule of the user's own is a topic their AI applies: it keeps nothing out of the log.
  await saveRule('hushproject', 'never_store');
  const mine = await admit(messages, [message('4', 'notes on hushproject for Friday')]);
  assert.equal(mine.admitted, 1);

  const ids = await logged();
  assert.ok(ids.has('files:Holiday plan.pdf@' + at));
  assert.ok(ids.has('messages:4'));
  for (const id of ['files:Old passwords.txt@' + at, 'messages:3'])
    assert.ok(!ids.has(id), `${id} is not written`);
});

test('the door reads every string a body holds, nested ones too', async () => {
  const nested = event('messages', '6', {
    title: 'Deploy',
    notes: ['key sk-live-8hT2qW5eR9yU1iO4pA7sD3fG']
  });
  const r = await admit(messages, [nested]);
  assert.deepEqual(counts(r), { admitted: 0, withheld: [{ category: 'credentials', count: 1 }] });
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
  assert.deepEqual(counts(r), { admitted: 0, withheld: [{ category: 'credentials', count: 1 }] });
});

test('the door returns what it wrote, refreshed ones included, and never a dropped one', async () => {
  await admit(messages, [message('8', 'see you at noon')]);
  const r = await admit(messages, [
    message('8', 'see you at one'),
    message('9', 'use sk-live-2kJ7hG4fD9sA1qW6eR3tY8uP'),
    message('10', 'running late')
  ]);
  assert.equal(r.admitted, 1, 'only the new message is a new row');
  assert.deepEqual(
    r.written.map((e) => [e.id, e.body.text]),
    [
      ['messages:8', 'see you at one'],
      ['messages:10', 'running late']
    ]
  );
});

test('a sign-in code in a message or alert never reaches the log; the same words elsewhere do', async () => {
  const r = await admit(messages, [
    message('20', 'G-482913 is your Google verification code.'),
    { ...message('21', 'Your Chase one-time passcode is 48291367'), kind: 'alert' },
    // A code word with a code-shaped number is held, erring toward yes, whatever it opens.
    message('22', 'Door code 4821, see you at 7'),
    message('23', 'Table for 4821 guests, see you at 7')
  ]);
  assert.deepEqual(counts(r), { admitted: 1, withheld: [{ category: 'credentials', count: 3 }] });
  const ids = await logged();
  assert.ok(ids.has('messages:23'));
  assert.ok(!ids.has('messages:20') && !ids.has('messages:21') && !ids.has('messages:22'));
  // A page title is not a message: only messages and alerts are read for codes.
  const visits = { id: 'visits', runs: { everyMinutes: 2 } as Source['runs'] };
  const page = {
    ...event('visits', 'p1', { title: 'Your login code is 4821 - Help Center' }),
    kind: 'visit'
  };
  assert.equal((await admit(visits, [page])).admitted, 1);
});

describe('one-time codes', () => {
  // One-time codes kept before the door knew them: the startup pass takes them out of the list,
  // the day and the log's text, and leaves everything else. Made-up messages only.
  before(emptyMemory);

  const at = '2026-11-25T09:00:00.000Z';
  const CODE = 'G-482913 is your Google verification code. Don’t share your code with anyone.';

  test('codes kept before go from the list, the day and the log; the rest stays', async () => {
    const mem = await memory();
    const db = mem.db;
    await db.query(
      `insert into keepers (id, kind, title, detail) values
       ('k1', 'scam', 'Looks like a scam: asks for a code', $1),
       ('k2', 'ask', 'Bring the cake on Friday', 'Can you bring the cake on Friday?')`,
      [CODE]
    );
    await db.query(
      `insert into moments (id, at, source, kind, title, detail) values
       ('m1', $1, 'messages', 'message', 'A message', $2),
       ('m2', $1, 'messages', 'message', 'A message', 'Table for 4821 guests, see you at 7')`,
      [at, CODE]
    );
    await mem.appendEvents([
      {
        id: 'messages:1',
        at,
        seen: at,
        source: 'messages',
        kind: 'message',
        handles: [],
        body: { text: CODE }
      },
      {
        id: 'messages:2',
        at,
        seen: at,
        source: 'messages',
        kind: 'message',
        handles: [],
        body: { text: 'running late' }
      }
    ]);

    assert.deepEqual(await forgetOneTimeCodes(), {
      keepers: 1,
      moments: 1,
      writing: 0,
      events: 1,
      passages: 0,
      claims: 0
    });
    assert.deepEqual(
      (await db.query<{ id: string }>(`select id from keepers`)).rows.map((r) => r.id),
      ['k2']
    );
    assert.deepEqual(
      (await db.query<{ id: string }>(`select id from moments`)).rows.map((r) => r.id),
      ['m2']
    );
    const texts = new Map((await mem.events()).map((e) => [e.id, e.body.text]));
    assert.equal(
      texts.get('messages:1'),
      undefined,
      'the code event keeps its place, not its text'
    );
    assert.equal(texts.get('messages:2'), 'running late');
    // A second start finds nothing more.
    assert.deepEqual(await forgetOneTimeCodes(), {
      keepers: 0,
      moments: 0,
      writing: 0,
      events: 0,
      passages: 0,
      claims: 0
    });
  });
});
