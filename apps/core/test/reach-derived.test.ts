// A correction reaches what came from the old fact even when the chat's AI named no line
// (eval 14, gap 3.4), by id: a list item made from the message a fixed line was formed from. Near
// in meaning with no id shared asks nothing
// (docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md); a plain new fact
// asks about none. A throwaway
// memory and a stand-in embedder that puts every line about the club's scales on one axis. Every
// person, club and word here is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { axis } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('reach-derived');

// "scales" is one meaning, "allotment" another, the car a third, anything else a fourth. The
// car's service item is only part the car's meaning (0.6): near enough for an item built on the
// corrected line, too far for one found by meaning alone.
const partly = axis(4).map((v, i) => (i === 5 ? 0.8 : v * 0.6));
before(() =>
  useEmbedder(async (texts) =>
    texts.map((t) =>
      /^Take the Corolla/.test(t)
        ? partly
        : axis(
            /scales/i.test(t)
              ? 1
              : /allotment/i.test(t)
                ? 2
                : /corolla|yaris|car\b/i.test(t)
                  ? 4
                  : 3
          )
    )
  )
);
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const { keepNotes } = await import('../src/lib/server/noted.ts');
const { claimById, notRight } = await import('../src/lib/server/truth/bind.ts');
const { formFindings } = await import('../src/lib/server/truth/findings.ts');

beforeEach(async () => {
  const db = (await memory()).db;
  await db.query(`delete from claim_links`);
  await db.query(`delete from claims`);
  await db.query(`delete from keepers`);
});

/** Two of Uuli's reveal lines, each under its own handle, as a run keeps them: their ids. */
async function uuliLines(): Promise<{ scales: ClaimId; allotment: ClaimId }> {
  const line = (text: string, handle: string) => ({
    op: 'add' as const,
    claim: {
      subject: 'self' as const,
      text,
      source: 'uuli.reveal' as const,
      force: 'states' as const,
      bound: 'sure' as const,
      handle
    }
  });
  const [scales, allotment] = (
    await apply('test', [
      line('The weighing club wants you on the scales while Owen is away.', 'finding:a'),
      line('Your allotment fills Saturday mornings.', 'finding:b')
    ])
  ).added;
  return { scales, allotment };
}

test('a correction that names no line asks nothing by meaning alone: no id shared, no question', async () => {
  // docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md
  const { scales } = await uuliLines();
  const [kept] = await keepNotes(
    'line-1',
    [
      {
        text: "Owen is back, so I'm not on the scales on Sunday.",
        because: "Owen is back, so I'm not on the scales on Sunday."
      }
    ],
    new Date('2026-12-07T21:00:00Z')
  );
  assert.equal(kept.still, undefined);
  // The line still stands: nothing was asked, so nothing changed.
  const [c] = await (await memory()).claims({ ids: [scales] });
  assert.equal(c.status, 'standing');
});

test('a new fact told beside it, not read as a correction, asks about nothing', async () => {
  await uuliLines();
  const [kept] = await keepNotes(
    'line-2',
    [
      {
        text: 'I bought new scales for the kitchen.',
        because: 'I bought new scales for the kitchen.'
      }
    ],
    new Date('2026-12-07T21:00:00Z')
  );
  assert.equal(kept.still, undefined);
});

test('fixing a line reaches the list items made from the messages it was formed from', async () => {
  const db = (await memory()).db;
  // A reveal line formed from Pat's message, and two items: one made from that message, one from
  // another of Pat's about something else.
  const [handle] = await formFindings(
    'uuli.reveal',
    [
      {
        text: 'The Corolla is the whole business, so its service matters.',
        about: [],
        confidence: 'medium',
        receipts: [{ source: 'imessage', detail: 'Pat Ruiz' }],
        evidence: ['imessage:41']
      }
    ],
    new Date('2026-12-05T10:00:00Z')
  );
  const [line] = await (await memory()).claims({ handles: [handle!] });
  assert.deepEqual(line.evidence, ['imessage:41']);
  await db.query(
    `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found)
     values ('k:car', 'plan', 'Take the Corolla in for its service', 'Pat Ruiz', 'Messages',
             'chat-pat', 'open', '["imessage:41"]', now()),
            ('k:cake', 'promise', 'Bring a cake on Friday', 'Pat Ruiz', 'Messages', 'chat-pat',
             'open', '["imessage:42"]', now())`
  );
  // "Not right?" on the line's card: no AI was given what it bears on, so the user is asked.
  const done = await notRight(line.id, {
    words: 'My car is a Yaris, not a Corolla.',
    now: new Date('2026-12-07T21:00:00Z')
  });
  assert.equal((await claimById(line.id))?.status, 'superseded');
  assert.deepEqual(
    done.stillRight.map((s) => s.claim),
    ['item:k:car']
  );
});
