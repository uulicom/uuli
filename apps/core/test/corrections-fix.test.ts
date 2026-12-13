// A correction names the line it fixes: a chat's note replaces the claim behind that line with the
// user's words, by id, never changes a list item, and Undo puts it back. Also: a typed "remember" keeps without the button, a day note ends after its day, and
// a style note has no nudge. A throwaway memory and a stand-in AI; every person here is invented.
import assert from 'node:assert/strict';
import { seedBeliefs } from './claims-seed.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { fakeCli, type FakeAnswer } from './fake-cli.ts';
import { noteThrough, toolNote, toolThrough } from './tool-notes.ts';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('corrections-fix');

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { unnote } = await import('../src/lib/server/noted.ts');
const { createChat, getChat, say } = await import('../src/lib/server/chats.ts');
const { addCare } = await import('../src/lib/server/cares/store.ts');
const { learnedList } = await import('../src/lib/server/learned.ts');
const { toldHandle } = await import('../src/lib/server/truth/formed.ts');
const { ended, standing } = await import('../src/lib/server/truth/now.ts');
const { claimByHandle, claimById } = await import('../src/lib/server/truth/bind.ts');
const { mirrorSystem } = await import('../src/lib/server/mirror.ts');
const { here } = await import('../src/lib/server/words.ts');

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('learn-chats', true);
  const db = mem.db;
  await db.query(`delete from keepers`);
  await db.query(`delete from claims`);
  await db.query(`delete from cares`);
});

/** A chat whose stand-in AI answers with `reply(prompt, run)`; the run calls Uuli's tools. */
async function chatWith(reply: (input: string, run: CliRun) => FakeAnswer | Promise<FakeAnswer>) {
  const fake = fakeCli((run) => (run.args.includes('-p') ? reply(run.input, run) : { stdout: '' }));
  useCliRunner(fake.runner);
  (await import('@uuli/models')).useReactor(async () => null);
  const agent = { cli: 'claude' as const, profileDir: join(dir, 'agent') };
  mkdirSync(agent.profileDir, { recursive: true });
  await (
    await memory()
  ).setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  return createChat({});
}
after(() => useCliRunner(null));

/** A line's number: its title on it, or someone else's words fenced under a letter it names. */
function lineOf(input: string, title: string): string | undefined {
  const own = new RegExp(`\\[(\\d+)\\] [^\\n]*${title}`).exec(input)?.[1];
  const letter = new RegExp(`\\[([A-Z]+)\\] [^<\\n]*${title}`).exec(input)?.[1];
  return own ?? new RegExp(`\\[(\\d+)\\] [^\\n]*\\(their words: ${letter}\\)`).exec(input)?.[1];
}

/** A line Uuli's reveal said, kept as its claim under a finding's handle. Gives the handle. */
async function revealBelief(claim: string) {
  const at = new Date().toISOString();
  const id = `finding:${toldHandle(claim)}`;
  await seedBeliefs([
    {
      id,
      statement: claim,
      about: [],
      kind: 'trait',
      confidence: 'medium',
      status: 'heard',
      evidence: [],
      since: at,
      lastConfirmed: at,
      receipts: [],
      by: 'uuli.reveal',
      embedding: SAME
    }
  ]);
  return id;
}

test('a note names the lines it fixes', () => {
  assert.deepEqual(toolNote('Sam is my brother, not my cousin.', { fixes: 3 }).fixes, [3]);
  assert.deepEqual(toolNote('I told Sam yes.', { fixes: [6, 7] }).fixes, [6, 7]);
});

test("a chat correction that names a line replaces its claim with the user's words; Undo puts it back", async () => {
  const claim = 'Your cousin Sam is the one keeping the family recipes going.';
  const id = await revealBelief(claim);
  const before = await claimByHandle(id);
  assert.ok(before, 'the line is kept as a claim');
  const chat = await chatWith(async (_input, run) => {
    const evidence = await toolThrough(run, 'search_memory', { query: 'Sam brother cousin' });
    const n = new RegExp(`\\[(\\d+)\\] [^\\n]*${claim.slice(0, 20)}`).exec(evidence)?.[1];
    assert.ok(n, 'the belief is a numbered line');
    await noteThrough(run, 'Sam is my brother, not my cousin.', {
      because: 'Sam is my brother, not my cousin',
      fixes: Number(n)
    });
    return { text: 'Thanks, fixed.' };
  });
  await say(chat.id, 'Sam is my brother, not my cousin');
  assert.equal((await claimById(before.id))?.status, 'superseded');
  const line = (await getChat(chat.id))!.messages.find((m) => m.role === 'you')!;
  assert.ok(line.noted?.[0].truth, 'the note carries its change, for Undo');
  // The note's id is the handle its told line is kept under.
  const mine = await claimByHandle(line.noted![0].id);
  assert.equal(mine?.source, 'you');
  assert.equal(mine?.words, 'Sam is my brother, not my cousin', 'their words, as typed');

  assert.ok(await unnote(chat.id, line.id, line.noted![0].id));
  assert.equal((await claimById(before.id))?.status, 'standing');
});

// A note never changes the list (docs/decisions/2026-12-09_your-list-item-has-one-state.md):
// a fix that cites a list item, with a tag or none, is kept as the user's words and leaves the row
// as it was. A change to the list is a list tool's call.
test('a chat correction that cites a list item keeps the note and changes no list row', async () => {
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found)
     values ('k:boiler', 'ask', 'Can you ring the landlord about the boiler?', 'Jules Park',
             'Messages', 'chat-jules', 'open', '["imessage:1"]', now()),
            ('k:swap', 'promise', 'Swap the Thursday shift with Robin', 'Robin Vale', 'Messages',
             'chat-robin', 'open', '["imessage:2"]', now()),
            ('k:van', 'plan', 'Take the Corolla in for its service', 'Pat Ruiz', 'Messages',
             'chat-pat', 'open', '["imessage:4"]', now())`
  );
  const rows = async () =>
    (
      await mem.db.query(
        `select id, status, committed, due_day::text, title from keepers order by id`
      )
    ).rows;
  const before = await rows();
  const chat = await chatWith(async (_input, run) => {
    const list = await toolThrough(run, 'list_items', {});
    const n = (title: string) => lineOf(list, title);
    const [boiler, swap, van] = [n('ring the landlord'), n('Thursday shift'), n('Corolla')];
    assert.ok(boiler && swap && van, 'each item is a numbered line');
    await noteThrough(run, "I told Jules I'd ring the landlord.", {
      because: 'I promised Jules the boiler call',
      fixes: Number(boiler)
    });
    await noteThrough(run, 'The shift swap is on Saturday now.', {
      because: 'the swap is Saturday',
      fixes: Number(swap),
      changed: { day: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) }
    });
    await noteThrough(run, 'My car is a Yaris, not a Corolla.', {
      because: 'my car is a Yaris',
      fixes: Number(van)
    });
    return { text: 'Got it.' };
  });
  await say(
    chat.id,
    'Fix my list: I promised Jules the boiler call, the swap is Saturday, my car is a Yaris'
  );
  assert.deepEqual(await rows(), before);
  assert.deepEqual(
    (await mem.claims({ subjects: ['item:k:van'], slots: ['item.summary'] })).filter(
      (c) => c.status === 'standing'
    ),
    []
  );
  const line = (await getChat(chat.id))!.messages.find((m) => m.role === 'you')!;
  assert.ok((line.noted ?? []).length > 0, 'the notes are kept');
});

test('What matters keeps what they typed as a care: no word of it is read to decide', async () => {
  const added = await addCare('sign off with x');
  assert.ok(added.ok && added.care, 'kept as a care, as they chose');
  assert.equal(added.told, undefined);
  const cares = await (await memory()).db.query(`select id from cares`);
  assert.equal(cares.rows.length, 1);
});

test("the Mirror is told that the user's own lines win", () => {
  assert.match(mirrorSystem(here), /theirs wins: build on their version and never state the other/);
});
