// A belief whose list item moved since it was written is written again, once a run (round 2b,
// Shape P part 4, decision 8). Properties, over any wording of the belief:
// - it is queued exactly when one of its items changed after it was said, or its due day passed
//   since; its words never decide;
// - with no AI picked nothing is queued; a belief the run just wrote is left out.
// Then the call: one through the reveal's gate, its ledger row first, the belief and where its
// item stands today, never the item's title; the new belief stands under the same handle, and
// Undo puts the old one back. A headline that cites a belief written again is rebuilt from the new
// one, with its aside. Every word here is invented.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { AccessChoice, ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { anyWording, forAll, seedOf } from './property/gen.ts';

const dir = useThrowawayHome('belief-moved', { tmp: true });

// The stand-in AI: a headline rebuild gets a part, a moved belief its new words.
const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  join(dir, 'ai'),
  `input.includes('Parts to write again')
    ? { parts: [{ part: 1, text: 'You keep your word on the timber, even when it runs late.', rests_on: [1] }] }
    : { beliefs: [{ n: 1, text: 'You said you would send the timber quote, and it is still open, a day past its date.' }] }`
);

const { memory } = await import('@uuli/memory');
const { apply } = await import('#lib/server/truth/apply.ts');
const { undoChange } = await import('#lib/server/truth/bind.ts');
const { formHeadline, HEADLINE } = await import('#lib/server/truth/formed.ts');
const { rendering } = await import('#lib/server/truth/now.ts');
const rebuild = await import('#lib/server/truth/rebuild.ts');

before(() => useEmbedder(ownAxes()));
after(() => {
  useEmbedder(null);
  rebuild.clearRebuilds();
  rebuild.rebuildHold();
});
beforeEach(async () => {
  await emptyMemory();
  rebuild.clearRebuilds();
  rebuild.rebuildHold(3_600_000);
});

const ACCESS: AccessChoice = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent,
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: false }
};

/** The real clock: the list reads its rows against it. */
const NOW = new Date();
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const HANDLE = 'finding:timber';
const TITLE = 'Send the timber quote';

/** One list item, found 10 days ago, with a later change `changed` days ago when given. */
async function item(
  opts: { status?: string; dueDay?: string | null; changed?: number | null; id?: string } = {}
): Promise<string> {
  const id = opts.id ?? 'k:quote';
  const history = [
    { change: 'Found in a message', at: ago(10).toISOString() },
    ...(opts.changed != null
      ? [{ change: 'You moved it to waiting', at: ago(opts.changed).toISOString() }]
      : [])
  ];
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, confidence, title_by, evidence, committed, due_day, status, history, found)
     values ($1, 'promise', $2, 'heard', 'them', '["imessage:41"]'::jsonb, true, $3, $4, $5::jsonb, $6)`,
    [
      id,
      TITLE,
      opts.dueDay ?? null,
      opts.status ?? 'open',
      JSON.stringify(history),
      ago(10).toISOString()
    ]
  );
  return id;
}

/** One of the reveal's beliefs about `items`, said `said` days ago. */
async function belief(text: string, items: string[], said: number): Promise<ClaimId> {
  return (
    await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          about: items.map((i) => `item:${i}`),
          text,
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure',
          saidAt: ago(said).toISOString(),
          handle: HANDLE
        }
      }
    ])
  ).added[0];
}

const DUES = ['none', 'ahead', 'passed-since', 'passed-before'] as const;

test('property: a belief is queued exactly when its item moved after it was said, whatever its words', async () => {
  const seen = new Set<boolean>();
  await forAll(
    seedOf('belief-moved'),
    16,
    (r) => ({
      wordings: [anyWording(r), anyWording(r)],
      status: r.pick(['open', 'open', 'done', 'dismissed'] as const),
      changedAfter: r.chance(0.5),
      due: r.pick(DUES)
    }),
    async (c) => {
      // Said 4 days ago; a change 2 days ago is after it, 6 days ago before it.
      const dueDay =
        c.due === 'ahead'
          ? isoDay(new Date(NOW.getTime() + 2 * DAY))
          : c.due === 'passed-since'
            ? isoDay(ago(1))
            : c.due === 'passed-before'
              ? isoDay(ago(6))
              : null;
      const expected = c.changedAfter || (c.status === 'open' && c.due === 'passed-since');
      seen.add(expected);
      const outcomes: boolean[] = [];
      for (const words of c.wordings) {
        await emptyMemory();
        const id = await item({ status: c.status, dueDay, changed: c.changedAfter ? 2 : 6 });
        const b = await belief(words, [id], 4);
        const moved = await rebuild.movedBeliefs(NOW);
        outcomes.push(moved.includes(b));
      }
      if (outcomes.some((o) => o !== expected))
        return `expected ${expected}, got ${outcomes.join(' and ')}`;
      return true;
    }
  );
  assert.equal(seen.size, 2, 'both outcomes were drawn');
});

test('a belief about no item, or an item no longer listed, is never queued', async () => {
  await item({ changed: 1 });
  await belief('You keep the workshop tidy.', [], 4);
  await belief('You owe someone a call.', ['k:gone'], 4);
  assert.deepEqual(await rebuild.movedBeliefs(NOW), []);
});

test('with no AI picked nothing is queued; with one, one key; a belief the run wrote is left out', async () => {
  const id = await item({ changed: 2 });
  const b = await belief('You sent the timber quote.', [id], 4);
  assert.deepEqual(await rebuild.queueMovedBeliefs(NOW), []);
  assert.deepEqual(rebuild.queuedRebuilds(), []);
  await (await memory()).setSetting('access', ACCESS);
  assert.deepEqual(await rebuild.queueMovedBeliefs(NOW, new Set([b])), []);
  assert.deepEqual(rebuild.queuedRebuilds(), []);
  assert.deepEqual(await rebuild.queueMovedBeliefs(NOW), [b]);
  assert.deepEqual(rebuild.queuedRebuilds(), [rebuild.MOVED]);
  // A second run while it waits queues nothing more: one call at most.
  await rebuild.queueMovedBeliefs(NOW);
  assert.deepEqual(rebuild.queuedRebuilds(), [rebuild.MOVED]);
});

test('one call through the reveal’s gate writes the belief again from where its item stands', async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  const id = await item({ dueDay: isoDay(ago(1)) });
  const b = await belief('You sent the timber quote.', [id], 4);
  const before = sent().length;
  assert.deepEqual(await rebuild.queueMovedBeliefs(NOW), [b]);
  assert.equal(await rebuild.rebuildNow(rebuild.MOVED), true);
  assert.equal(sent().length, before + 1, 'one call');
  const prompt = sent().at(-1) ?? '';
  assert.match(prompt, /Today/);
  assert.match(prompt, /\[1\] You sent the timber quote\. \(their list: open, .*1 day past\)/);
  // The item's own title never leaves: only where it stands.
  assert.doesNotMatch(prompt, new RegExp(TITLE));
  // The ledger row is the reveal's, and it is the only one.
  assert.deepEqual(
    (await mem.egress({ limit: 10 })).map((r) => r.purpose),
    ['reveal']
  );
  const now = await mem.claims({ handles: [HANDLE], statuses: ['standing'] });
  assert.deepEqual(
    now.map((c) => c.text),
    ['You said you would send the timber quote, and it is still open, a day past its date.']
  );
  assert.deepEqual(now[0].about, [`item:${id}`]);
  assert.equal((await mem.claims({ ids: [b] }))[0].status, 'retired');
  // Written after the item moved, it is not queued again.
  assert.deepEqual(await rebuild.movedBeliefs(NOW), []);
  // Undo puts the old belief back.
  const [change] = await mem.truthChanges(1);
  assert.equal(change.action, 'rewrite');
  assert.ok(await undoChange(change.seq));
  assert.equal((await mem.claims({ ids: [b] }))[0].status, 'standing');
});

test('a headline that cites a belief written again is rebuilt from the new one, with its aside', async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  const id = await item({ dueDay: isoDay(ago(1)) });
  const b = await belief('You sent the timber quote.', [id], 4);
  await formHeadline({ headline: 'You always deliver on time.' }, ago(4), [[b]]);
  await rebuild.queueMovedBeliefs(NOW);
  await rebuild.rebuildNow(rebuild.MOVED);
  assert.equal((await rendering(HEADLINE))?.fresh, false);
  rebuild.clearRebuilds();
  assert.equal(await rebuild.rebuildNow(HEADLINE), true);
  const prompt = sent().at(-1) ?? '';
  assert.match(prompt, /Parts to write again/);
  assert.match(
    prompt,
    /\[1\] You said you would send the timber quote, and it is still open, a day past its date\. \(their list: open, /
  );
  assert.doesNotMatch(prompt, /You sent the timber quote/);
  assert.deepEqual((await rendering(HEADLINE))?.shown, [
    'You keep your word on the timber, even when it runs late.'
  ]);
});
