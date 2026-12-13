// A correction to something the chat was never shown
// (docs/decisions/2026-12-07_one-truth-layer.md, "When there is no line to name";
// docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md). A note that names no
// line asks nothing by meaning: "Did you mean" offers only the refs the chat's AI named (`ask`).
// The pick binds by id, and nothing binds without one. `fixCandidates` only proposes a shortlist.
// Every person, event and word here is invented.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, ClaimId } from '@uuli/contract';
import { DIM } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const root = useThrowawayHome('fix-candidates');

const { memory } = await import('@uuli/memory');
const { useEmbedder, useMomentReader, useReactor } = await import('@uuli/models');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { keepNotes, answerAsking } = await import('../src/lib/server/noted.ts');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const { fixCandidates } = await import('../src/lib/server/truth/candidates.ts');
const { occurrences } = await import('../src/lib/server/truth/now.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { noteThrough } = await import('./tool-notes.ts');
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
type SentLine = import('../src/lib/server/recall/index.ts').SentLine;

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(root, 'ai-login') };
mkdirSync(agent.profileDir, { recursive: true });

/**
 * Meaning by topic: a text about lanterns, kayaks or the allotment sits on that topic's axis, and
 * one about more than one sits between them. Anything else gets an axis of its own.
 */
const TOPICS: [RegExp, number][] = [
  [/lantern/i, 1],
  [/kayak|paddle/i, 2],
  [/allotment/i, 3]
];
function topicVectors() {
  const own = new Map<string, number>();
  return async (texts: string[]) =>
    texts.map((t) => {
      const on = TOPICS.filter(([re]) => re.test(t)).map(([, i]) => i);
      if (!on.length) {
        if (!own.has(t)) own.set(t, 10 + (own.size % (DIM - 10)));
        on.push(own.get(t)!);
      }
      const v = new Array<number>(DIM).fill(0);
      for (const i of on) v[i] = 1 / Math.sqrt(on.length);
      return v;
    });
}

before(() => {
  useEmbedder(topicVectors());
  useReactor(async () => null);
});
after(() => {
  useEmbedder(null);
  useCliRunner(null);
  useMomentReader(null);
});
beforeEach(async () => {
  await emptyMemory();
  useCliRunner(null);
  useMomentReader(null);
  await mem.setSetting('learn-chats', true);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
});

/** The lantern workshop, ten days ahead at 6 PM, on the calendar ahead only: no Memory node. */
async function lanternWorkshop(): Promise<Date> {
  const at = new Date();
  at.setDate(at.getDate() + 10);
  at.setHours(18, 0, 0, 0);
  const now = new Date();
  await mem.replaceCalendarAhead({
    from: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    to: new Date(now.getTime() + 120 * 86_400_000).toISOString(),
    readAt: now.toISOString(),
    rows: [
      {
        id: 'ev-lantern',
        series: null,
        title: 'Lantern-making workshop',
        at: at.toISOString(),
        end: new Date(at.getTime() + 2 * 3_600_000).toISOString(),
        allDay: false,
        day: null,
        calendar: 'Home',
        location: null,
        invited: false,
        cancelled: false,
        people: 0,
        readAt: now.toISOString(),
        node: null
      }
    ]
  });
  return at;
}

/** Something the user told Uuli about the allotment: the line the chat is about. */
async function allotmentLine(): Promise<ClaimId> {
  const done = await apply('test', [
    {
      op: 'add',
      claim: {
        subject: 'self',
        text: 'Your allotment is plot 14 by the gate.',
        words: 'My allotment is plot 14 by the gate.',
        wordsBy: 'you',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
  return done.added[0];
}

/** A chat with the user's line in it, so a note can be kept against the line. */
async function chatLine(id: string, text: string): Promise<void> {
  await mem.db.query(`insert into chats (id, title) values ($1, 'Allotment')`, [`chat-${id}`]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`,
    [id, `chat-${id}`, text]
  );
}

/** The line number the prompt gave a line matching `re`. */
const numberOf = (input: string, re: RegExp): string => {
  const line = input.split('\n').find((l) => /^\[\d+\]/.test(l) && re.test(l));
  assert.ok(line, `no line matching ${re} in:\n${input}`);
  return /^\[(\d+)\]/.exec(line)![1];
};
const isAnswer = (run: CliRun) => !run.input.includes('Sentences to check:');

const ASKED =
  'Which of my allotment beds get the winter sun? Also, the lantern workshop is at 6:45 PM now.';

describe('a correction to something the chat never showed', () => {
  test("a fix that names no line asks nothing when the thing is not among the answer's own lines", async () => {
    await lanternWorkshop();
    await allotmentLine();
    const fake = fakeCli(async (run) => {
      const n = numberOf(run.input, /allotment/i);
      if (isAnswer(run))
        await noteThrough(run, 'The lantern workshop starts at 6:45 PM now.', {
          because: 'the lantern workshop is at 6:45 PM now'
        });
      return { text: `The beds along the south fence do [${n}].\nUsed: ${n}` };
    });
    useCliRunner(fake.runner);
    const a = await answerQuestion({ question: ASKED, chat: 'chat-asked' });
    // The chat was about the allotment: the workshop was not among its lines, so meaning alone
    // would be the only link. No question.
    assert.ok(!fake.runs.filter(isAnswer)[0].input.includes('Lantern-making'));
    assert.equal(a.noted?.[0].ask, undefined);
  });

  /**
   * An answer that cites the workshop's line but fixes it by a number no line has, with the new
   * time: the fix names no line it can, so "Did you mean" offers what the answer cited whose time
   * would change.
   */
  const citesWorkshop = () =>
    fakeCli(async (run) => {
      const n = numberOf(run.input, /Lantern-making workshop/);
      const m = numberOf(run.input, /allotment/i);
      if (isAnswer(run))
        await noteThrough(run, 'The lantern workshop starts at 6:45 PM now.', {
          because: 'the lantern workshop is at 6:45 PM now',
          fixes: 999,
          changed: { time: '18:45' }
        });
      return {
        text: `South fence [${m}]. The workshop is on your calendar [${n}].\nUsed: ${m}, ${n}`
      };
    });

  test('a fix by a number no line has asks nothing by meaning, though the answer cited the line', async () => {
    await lanternWorkshop();
    await allotmentLine();
    useCliRunner(citesWorkshop().runner);
    const a = await answerQuestion({ question: ASKED, chat: 'chat-asked' });
    assert.equal(a.noted?.[0].ask, undefined);
    assert.equal((await mem.claims({ touching: ['event:ev-lantern'] })).length, 0);
  });

  test('the AI names what to ask about; nothing binds before the pick, and the pick binds by id', async () => {
    const at = await lanternWorkshop();
    const allotment = await allotmentLine();
    await chatLine('line-2', ASKED);
    const [kept] = await keepNotes('line-2', [
      {
        text: 'The lantern workshop starts at 6:45 PM now.',
        because: 'the lantern workshop is at 6:45 PM now',
        ask: ['event:ev-lantern']
      }
    ]);
    assert.deepEqual(kept.asking?.options, [
      { ref: 'event:ev-lantern', label: 'Lantern-making workshop' }
    ]);
    const asked = kept.asking!.claim;
    const touching = () => mem.claims({ touching: ['event:ev-lantern'] });
    assert.equal((await touching()).length, 0);
    assert.equal(Date.parse((await occurrences({ ids: ['ev-lantern'] }))[0].at), at.getTime());
    // A line it did not offer is refused.
    assert.equal((await answerAsking('line-2', asked, `claim:${allotment}`)).ok, false);
    assert.equal((await mem.claims({ ids: [allotment] }))[0].status, 'standing');
    const picked = await answerAsking('line-2', asked, 'event:ev-lantern');
    assert.ok(picked.ok && picked.change);
    const bound = await touching();
    assert.equal(bound.length, 1);
    assert.equal(bound[0].bound, 'exact');
  });

  test('a note far from everything asks nothing, though the message names something near', async () => {
    await lanternWorkshop();
    await allotmentLine();
    useCliRunner(
      fakeCli(async (run) => {
        if (isAnswer(run))
          await noteThrough(run, 'I typed my login into a fake site today.', {
            because: 'the lantern workshop is at 6:45 PM now'
          });
        return { text: 'Change that password now.' };
      }).runner
    );
    // The message speaks of the lantern workshop, but the note is about something else.
    const a = await answerQuestion({ question: ASKED, chat: 'chat-asked' });
    assert.equal(a.noted?.[0].ask, undefined);
  });

  test('"Neither" binds nothing', async () => {
    await lanternWorkshop();
    await chatLine('line-3', ASKED);
    const [kept] = await keepNotes('line-3', [
      {
        text: 'The lantern workshop starts at 6:45 PM now.',
        because: 'the lantern workshop is at 6:45 PM now',
        ask: ['event:ev-lantern']
      }
    ]);
    const none = await answerAsking('line-3', kept.asking!.claim, null);
    assert.deepEqual(none, { ok: true, change: null, picked: 'Kept as you said it.' });
    assert.equal((await mem.claims({ touching: ['event:ev-lantern'] })).length, 0);
  });

  test('the search only proposes: nothing near, nothing offered; never by shared words', async () => {
    await lanternWorkshop();
    // Shares the words "workshop" and "starts" but not the meaning.
    await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'The pottery workshop starts on Sundays.',
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      }
    ]);
    const found = await fixCandidates(['The kayak workshop starts at 9 now.']);
    assert.deepEqual(found, []);
    const near = await fixCandidates(['The lantern thing moved.']);
    assert.deepEqual(
      near.map((c) => [c.ref, c.kind, c.label]),
      [['event:ev-lantern', 'event', 'Lantern-making workshop']]
    );
  });
});
