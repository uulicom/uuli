// A picker only where a pick changes something (docs/decisions/2026-12-08_a-picker-says-what-it-is-
// for.md; docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md). "Did you mean"
// offers only the refs the chat's AI named (`ask`), never by meaning; never the same thing twice
// on one line. It asks a question that says what a pick does, and a line after the pick says what
// it did. "Still right?" asks once per thing a line.
// Every person, event and word here is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { ClaimId } from '@uuli/contract';
import { DIM } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('picker-purpose');

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { keepNotes, answerAsking, withStillRight } = await import('#lib/server/noted.ts');
const { apply } = await import('#lib/server/truth/apply.ts');
const { askingQuestion, pickedLine, shortLabel } = await import('#lib/truth/asking.ts');

type NoteShown = import('../src/lib/server/noted.ts').NoteShown;

const mem = await memory();

/**
 * Meaning with set closeness: the note about the quilt show sits on axis 0; each text below sits at
 * the cosine its rule gives from it; anything else is far from everything.
 */
const NEAR: [RegExp, number][] = [
  [/quilt show|quilting fair/i, 0.9],
  [/sewing machine/i, 0.6],
  [/Juniper/i, 0.92]
];
function setMeaning() {
  const own = new Map<string, number>();
  return async (texts: string[]) =>
    texts.map((t) => {
      const v = new Array<number>(DIM).fill(0);
      if (/^Note:/.test(t)) {
        v[0] = 1;
        return v;
      }
      const rule = NEAR.find(([re]) => re.test(t));
      if (rule) {
        v[0] = rule[1];
        v[1] = Math.sqrt(1 - rule[1] ** 2);
        return v;
      }
      if (!own.has(t)) own.set(t, 10 + (own.size % (DIM - 10)));
      v[own.get(t)!] = 1;
      return v;
    });
}

before(() => useEmbedder(setMeaning()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

/** An open list item. */
async function item(id: string, title: string): Promise<void> {
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found)
     values ($1, 'ask', $2, 'Wilhelmina Oduya', 'Messages', 'chat-wilhelmina', 'open', '[]', now())`,
    [id, title]
  );
}

/** One claim, Uuli's unless `source` says otherwise. */
async function claim(text: string, opts: { source?: string; subject?: string } = {}) {
  const done = await apply('test', [
    {
      op: 'add',
      claim: {
        subject: (opts.subject ?? 'self') as 'self',
        text,
        source: (opts.source ?? 'uuli.reveal') as 'uuli.reveal',
        force: opts.source === 'you' ? 'settles' : 'states',
        bound: 'sure'
      }
    }
  ]);
  return done.added[0] as ClaimId;
}

async function chatLine(id: string): Promise<void> {
  await mem.db.query(`insert into chats (id, title) values ($1, 'Quilts')`, [`chat-${id}`]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'About the show')`,
    [id, `chat-${id}`]
  );
}

describe('"Did you mean" offers only what a pick changes, as the AI named it', () => {
  test('one line asks about one thing once: a later note does not offer it again', async () => {
    await item('k:show', 'Book a stall at the quilt show');
    await chatLine('line-1');
    const [a, b] = await keepNotes('line-1', [
      {
        text: 'The quilt show moved to Sunday.',
        because: 'The quilt show moved to Sunday.',
        ask: ['item:k:show']
      },
      {
        text: 'The quilting fair is in the barn now.',
        because: 'The quilting fair is in the barn now.',
        ask: ['item:k:show']
      }
    ]);
    assert.deepEqual(
      a.asking?.options.map((o) => o.ref),
      ['item:k:show']
    );
    assert.equal(b.asking, undefined, 'the same thing is not asked under a second note');
  });

  test('a thing another note on the line fixes is not offered beside it', async () => {
    await item('k:show', 'Book a stall at the quilt show');
    await chatLine('line-2');
    const [, b] = await keepNotes('line-2', [
      {
        text: 'I booked the quilt show stall.',
        because: 'I booked the quilt show stall.',
        fixes: ['keeper:k:show']
      },
      {
        text: 'The quilting fair is in the barn now.',
        because: 'The quilting fair is in the barn now.',
        ask: ['item:k:show']
      }
    ]);
    assert.equal(b.asking, undefined);
  });

  test('after a pick, the line says what it did, and keeps saying it', async () => {
    await item('k:show', 'Book a stall at the quilt show');
    await chatLine('line-3');
    const [kept] = await keepNotes('line-3', [
      {
        text: 'The quilt show moved to Sunday.',
        because: 'The quilt show moved to Sunday.',
        ask: ['item:k:show']
      }
    ]);
    const done = await answerAsking('line-3', kept.asking!.claim, 'item:k:show');
    assert.ok(done.ok && done.change);
    assert.equal(done.picked, 'Kept your words with "Book a stall at the quilt show".');
    const row = await mem.db.query<{ noted: { asking?: unknown; picked?: string }[] }>(
      `select noted from chat_messages where id = 'line-3'`
    );
    assert.equal(row.rows[0].noted[0].asking, undefined);
    assert.equal(row.rows[0].noted[0].picked, done.picked);
  });
});

describe('what the picker says', () => {
  test('the question says what picking does, by what the options are', () => {
    assert.deepEqual(askingQuestion(['claim:c:1', 'claim:c:2']), {
      question: 'Which of these does what you said correct?',
      does: 'Your words replace the one you pick.'
    });
    assert.deepEqual(askingQuestion(['event:ev-1', 'item:k:2']), {
      question: 'Which of these is what you said about?',
      does: 'Uuli keeps your words with the one you pick.'
    });
  });

  test('the line after a pick names what it changed; "Neither" keeps the words as said', () => {
    assert.equal(
      pickedLine({ ref: 'claim:c:1', label: 'You sew on Tuesdays.' }),
      'Replaced "You sew on Tuesdays." with your words.'
    );
    assert.equal(
      pickedLine({ ref: 'event:ev-1', label: 'Quilt show' }),
      'Kept your words with "Quilt show".'
    );
    assert.equal(pickedLine(null), 'Kept as you said it.');
    assert.equal(shortLabel('x'.repeat(80)).length, 60);
  });
});

describe('"Still right?" asks once per thing on a line', () => {
  test('two claims that read the same show as one chip, whichever note kept them', async () => {
    const a = await claim('Juniper teaches you appliqué.');
    const b = await claim('Juniper teaches you appliqué.', { source: 'uuli.mirror' });
    const noted: NoteShown[] = [
      { id: 'you:1', text: 'One', fresh: true, cares: [], still: [a] },
      { id: 'you:2', text: 'Two', fresh: true, cares: [], still: [b] }
    ];
    const rows = await withStillRight([{ id: 'line-4', noted }]);
    const chips = rows[0].noted!.flatMap((n) => n.stillRight ?? []);
    assert.deepEqual(
      chips.map((c) => c.claim),
      [a]
    );
  });
});
