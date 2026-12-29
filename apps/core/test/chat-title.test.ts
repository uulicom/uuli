import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { useEmbedder, useReactor } from '@uuli/models';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { fakeCli, isTitleRequest } from './fake-cli.ts';

const root = useThrowawayHome('chat-title', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { createChat, say, getChat, titleOf } = await import('#lib/server/chats.ts');
const { nameFirstMessage, shortTitle } = await import('#lib/server/chat-title.ts');
const { renameChat, markPrivate } = await import('#lib/server/chat-privacy.ts');
const mem = await memory();
const primary = { cli: 'claude' as const, profileDir: join(root, 'profile') };
const access = { agent: primary, aiReadsText: true, sources: {}, folders: [] };
const target = { primary, agent: primary, model: undefined, effort: undefined };
const opening = 'I would like some help choosing the right trees for my garden.';
const fallback = titleOf(opening);
const calls: string[] = [];
let pause: Promise<void> | undefined;
const fake = fakeCli(async (run) => {
  if (isTitleRequest(run)) {
    calls.push(run.input);
    await pause;
    return { value: { title: 'Garden tree selection' } };
  }
  return { text: 'Here are some trees.' };
});
before(async () => {
  mkdirSync(primary.profileDir, { recursive: true });
  useEmbedder(ownAxes());
  useReactor(async () => null);
  useCliRunner(fake.runner);
  await mem.setSetting('access', access);
});
after(() => {
  useCliRunner(null);
  useReactor(null);
  useEmbedder(null);
});
test('a single delayed title follows the first saved send without delaying the answer', async () => {
  const { id } = await createChat({});
  const waiting = Promise.withResolvers<void>();
  pause = waiting.promise;
  try {
    const said = await say(id, opening, { target, autoTitle: true });
    assert.ok(said);
    assert.equal((await getChat(id))?.chat.title, fallback);
  } finally {
    waiting.resolve();
    pause = undefined;
  }
  for (let i = 0; i < 100 && (await getChat(id))?.chat.title === fallback; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal((await getChat(id))?.chat.title, 'Garden tree selection');
  await say(id, 'Please choose evergreens.', { target, autoTitle: true });
  const named = await createChat({ title: 'My orchard' });
  await say(named.id, opening, { target, autoTitle: true });
  assert.equal((await getChat(named.id))?.chat.title, 'My orchard');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /right trees/);
  assert.doesNotMatch(calls[0], /evergreens|Here are some trees/);
});

test('the default login names an overridden chat and a late result respects manual and private names', async () => {
  const { id } = await createChat({ title: fallback });
  await mem.db.query(
    "insert into chat_messages (id,chat_id,role,text) values ('one',$1,'you',$2)",
    [id, opening]
  );
  const run = () =>
    nameFirstMessage(
      { ...target, agent: { cli: 'codex', profileDir: join(root, 'other') } },
      id,
      'one',
      opening,
      fallback,
      () => assert.fail('must not publish a stale title')
    );
  const prior = calls.length;
  await mem.setSetting('access', { ...access, aiReadsText: false });
  await run();
  assert.equal(calls.length, prior);
  await mem.setSetting('access', access);
  await markPrivate(id, true);
  await run();
  assert.equal((await getChat(id))?.chat.title, fallback);
  await markPrivate(id, false);
  await renameChat(id, fallback);
  await run();
  assert.equal((await getChat(id))?.chat.title, fallback);
  assert.equal(fake.runs.at(-1)?.cli, 'claude');
  assert.ok(calls.length > prior);
});
test('a malformed title leaves the original label available', () => {
  assert.equal(shortTitle(' “Orchard   trees” '), 'Orchard trees');
  for (const value of [null, {}, '', 'Go\nsomewhere', 'a'.repeat(50), 'Title: Notes', 'Notes…'])
    assert.equal(shortTitle(value), undefined);
});
