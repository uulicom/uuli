// What the user tells a chat reaches every later chat and is listed under What you told Uuli,
// where it can be edited or removed. A long question with a "remember" in it keeps only the fact,
// and a correction shows as a clean fact said to the user, keeping what was right. A throwaway
// memory and a stand-in AI; every person here is invented.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { fakeCli, type FakeAnswer } from './fake-cli.ts';
import { noteThrough } from './tool-notes.ts';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('told-carries');

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { keepTold } = await import('../src/lib/server/you-told.ts');
const { createChat, say } = await import('../src/lib/server/chats.ts');
const { LEARN_SETTING, editTold, learnedList, removeTold } =
  await import('../src/lib/server/learned.ts');

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting(LEARN_SETTING, true);
  const db = mem.db;
  await db.query(`delete from keepers`);
  await db.query(`delete from claims`);
});
after(() => useCliRunner(null));

/** A chat whose stand-in AI answers with `reply(prompt)`. */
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

/** What a new chat's AI is sent for `question`. */
async function newChatSees(question: string): Promise<string> {
  let seen = '';
  const chat = await chatWith((input) => {
    seen = input;
    return { text: 'Here you go.' };
  });
  await say(chat.id, question);
  return seen;
}

const SIZES = [
  'Ivy is a size 12 shoe and age 7-8 clothes.',
  'Otto is a size 9 shoe and age 4-5 clothes.',
  'Sam and I agreed £35 each per child for presents, no more.'
];

/** Twelve plans told since, each naming a time, longer together than a quarter of a chat's room. */
async function plansToldSince() {
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (let i = 0; i < 12; i++)
    await keepTold(
      `On ${days[i % 6]} at ${i % 5}pm I have the ${['choir', 'netball', 'pottery'][i % 3]} run number ${i}, so keep that evening clear.`,
      'note'
    );
}

test('a fact noted in one chat reaches a new chat, with many plans told since', async () => {
  const first = await chatWith(async (_input, run) => {
    for (const s of SIZES) await noteThrough(run, s);
    return { text: 'Got it.' };
  });
  await say(first.id, `Please remember: ${SIZES.join(' ')}`);
  await plansToldSince();

  const seen = await newChatSees('What shoe sizes do I buy, and how much can I spend on each?');
  for (const s of SIZES) assert.ok(seen.includes(s), `a new chat hears "${s}"`);
  assert.ok(
    !/What they told Uuli: \d+ of \d+ sent/.test(seen),
    'nothing they told Uuli is left out for room'
  );

  // Listed under What you told Uuli, as their own words.
  const rows = await learnedList();
  for (const s of SIZES)
    assert.ok(
      rows.some((r) => r.by === 'you' && r.words === s),
      s
    );
});

test('Edit on a told line keeps the new words in its place, and Remove takes it out of later chats', async () => {
  const kept = await keepTold(SIZES[0], 'note');
  assert.ok('handle' in kept);
  const better = 'Ivy is a size 13 shoe and age 8-9 clothes.';
  assert.equal(await editTold(kept.handle, better), 'edited');
  const words = (await learnedList()).map((r) => r.words);
  assert.ok(words.includes(better) && !words.includes(SIZES[0]), words.join(' | '));
  const seen = await newChatSees('What size shoes does Ivy take?');
  assert.ok(seen.includes(better) && !seen.includes(SIZES[0]));

  const id = (await learnedList()).find((r) => r.words === better)!.id;
  assert.equal(await removeTold([id]), 'removed');
  assert.ok(!(await newChatSees('What size shoes does Ivy take?')).includes(better));
});

test('the same sentence told with other words of theirs is a line of its own, so no amount is lost', async () => {
  const first = await keepTold('I paid Wren for it.', 'note', {
    because: 'I paid Wren £40 for the chair'
  });
  const second = await keepTold('I paid Wren for it.', 'note', {
    because: 'I paid Wren £55 for the table'
  });
  const again = await keepTold('I paid Wren for it.', 'note', {
    because: 'I paid Wren £55 for the table'
  });
  assert.ok(!('held' in first) && !('held' in second) && !('held' in again));
  assert.equal(first.fresh, true);
  assert.equal(second.fresh, true, 'other words: a new line');
  assert.notEqual(first.handle, second.handle);
  assert.equal(again.fresh, false, 'the same words: the same line, one more telling');
  assert.equal(again.handle, second.handle);
});
