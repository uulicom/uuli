import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
useThrowawayHome('orchestration-mcp', { scan: true, closeMemory: true, tmp: true });
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
const home = process.env.UULI_SCAN_HOME!,
  profileDir = join(home, '.claude');
mkdirSync(profileDir);
mkdirSync(join(home, 'bin'));
writeFileSync(join(profileDir, 'settings.json'), '{"model":"opus"}');
writeFileSync(join(home, 'bin', 'claude'), '', { mode: 0o700 });
process.env.PATH = join(home, 'bin') + delimiter + process.env.PATH;
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { toolThrough } = await import('./tool-notes.ts');
const { createChat, say, getChat, dismissChatOffers } = await import('#lib/server/chats.ts');
const { memory } = await import('@uuli/memory');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const { answerHandoff, restoreHandoffs } = await import('#lib/server/workflows/proposals.ts');
const { queueIdle } = await import('#lib/server/workflows/runner.ts');
const { cancelWake } = await import('#lib/server/workflows/wakeups.ts');
test('one approval for parallel MCP calls, fenced results wake the parent and finish one team', (t) =>
  orchard(t, false));
test('a missed sign-off prompts the same parent once before it finishes', (t) => orchard(t, true));
async function orchard(t: TestContext, missed: boolean) {
  const { db } = await memory();
  const models = await import('@uuli/models');
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
  t.after(() => {
    useCliRunner(null);
    models.useEmbedder(null);
    models.useReactor(null);
  });
  await (
    await memory()
  ).setSetting('access', {
    agent: { cli: 'claude', profileDir },
    liveReads: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const { id } = await createChat({ title: 'Orchard' });

  let launches = 0,
    wakes = 0;
  const results: string[] = [];
  const sizes: number[] = [];
  let prompt = '';
  useCliRunner(
    fakeCli(async (run) => {
      const supplied = JSON.stringify([run.input, run.args, run.chatInput]);
      if (!launches++) {
        await toolThrough(run, 'draft', { as: 'note', text: 'Orchard tally sheet' });
        const pears = { who: 'mira', task: 'Count the pear trees.' };
        assert.match(await toolThrough(run, 'spawn_worker', { ...pears, extra: true }), /extra/);
        results.push(await toolThrough(run, 'spawn_worker', pears));
        sizes.push(permitAsks().length);
        await restoreHandoffs();
        sizes.push(permitAsks().length);
        results.push(
          await toolThrough(run, 'spawn_worker', {
            who: { provider: 'claude', name: 'Pat', role: 'Gardener' },
            task: 'Count the apple trees.'
          })
        );
        sizes.push(permitAsks().length);
        return { text: 'Please review the team.' };
      }
      if (supplied.includes('Review team updates and coordinate')) {
        wakes++;
        prompt ||= supplied;
        if (missed && wakes === 1) return { text: 'I will check both counts.' };
        if (missed) assert.match(supplied, /You own the final decision/);
        results.push(await toolThrough(run, 'check_workers', {}));
        const misdirected = await toolThrough(run, 'control_workers', {
          action: 'post_update',
          workerIds: ['one'],
          summary: 'For one worker.'
        });
        assert.match(misdirected, /Omit workerIds/);
        for (let n = 0; n < 2; n++)
          await toolThrough(run, 'control_workers', {
            action: 'post_update',
            summary: 'Both counts are in. I am checking the totals.'
          });
        results.push(
          await toolThrough(run, 'control_workers', {
            action: 'finish_run',
            summary: 'The count is complete.'
          })
        );
        return { text: 'Both fruit counts are ready.' };
      }
      return { text: 'Fruit tally ' + launches };
    }).runner
  );
  await say(id, 'Ask the team to count the fruit trees in parallel.');
  assert.equal(permitAsks().length, 1, JSON.stringify(results));
  assert.equal(
    (
      await db.query(
        "select trail->'drafts'->0->>'text' as text from chat_messages where chat_id=$1 and role='uuli'",
        [id]
      )
    ).rows[0]?.text,
    'Orchard tally sheet'
  );
  const [card] = permitAsks();
  assert.equal(card.chats?.tasks.length, 2, JSON.stringify(results));
  assert.deepEqual(sizes, [0, 0, 0], 'no partial approval even after a stream reconnect');
  await restoreHandoffs();
  assert.equal(permitAsks()[0].code, card.code);
  assert.equal(
    await answerHandoff(card.id, card.code, true, {
      selected: [0, 1],
      envelope: card.chats?.envelope
    }),
    'started'
  );
  const current = () =>
    db.query<{ id: string; status: string }>(
      'select id,status from workflow_runs where parent_chat_id=$1',
      [id]
    );
  const team = (await current()).rows[0];
  t.after(() => cancelWake(team.id));
  for (let i = 0; i < 420 && !queueIdle(); i++) await wait(20);
  const { rows } = await db.query('select status,receipt from workflow_tasks where run_id=$1', [
    team.id
  ]);
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every((r) => r.status === 'completed'),
    JSON.stringify(rows)
  );
  assert.equal(wakes, missed ? 2 : 1, JSON.stringify(results));
  assert.deepEqual(
    (
      await db.query(
        "select payload->>'text' as text from workflow_events where run_id=$1 and kind='coordinator_update'",
        [team.id]
      )
    ).rows,
    [{ text: 'Both counts are in. I am checking the totals.' }]
  );
  assert.equal(
    launches,
    4 + Number(missed),
    'one wake plus at most one reminder, without another summary call'
  );
  const { postedSummaries } = await import('#lib/server/workflows/posted.ts');
  const { workflowResults } = await import('#lib/server/workflows/results.ts');
  const messages = (await getChat(id))!.messages.filter((m) => m.role === 'uuli');
  assert.equal(messages.length, 2 + Number(missed));
  const reply = messages.at(-1)!;
  assert.equal(reply.text, 'Both fruit counts are ready.');
  assert.equal(reply.trail?.teamRun, team.id);
  assert.equal(reply.trail?.runs?.[0]?.id, team.id);
  assert.deepEqual(
    (await postedSummaries(db)).filter((r) => r.parent === id),
    [{ id: reply.id, parent: id }]
  );
  assert.equal((await workflowResults(id, reply.id)).length, 2);
  assert.deepEqual(await workflowResults(id, messages[0].id), []);
  assert.match(prompt, /Fruit tally/);
  assert.match(results[2], /Fruit tally/);
  assert.equal((await current()).rows[0].status, 'completed', JSON.stringify(results));
  assert.equal(permitAsks().length, 0);
}

test('two standalone Antigravity chats stay editable offers and a fork copies only earlier text', async (t) => {
  const mem = await memory();
  const models = await import('@uuli/models');
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
  t.after(() => {
    useCliRunner(null);
    models.useEmbedder(null);
    models.useReactor(null);
  });
  await mem.setSetting('access', {
    agent: { cli: 'claude', profileDir },
    liveReads: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const { id } = await createChat({ title: 'Orchard' });
  const offers = ['Pears', 'Apples'].map((title) => ({
    title,
    provider: 'agy',
    prompt: 'Plan the harvest for ' + title
  }));
  const notes: string[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      for (const offer of offers) notes.push(await toolThrough(run, 'start_chats', offer));
      return { text: 'Review the messages.' };
    }).runner
  );
  await say(id, 'Start separate chats with Antigravity for pears and apples.');
  const history = (await getChat(id))!.messages;
  assert.deepEqual(history.at(-1)?.trail?.chatOffers, offers, JSON.stringify(notes));
  assert.equal(permitAsks().length, 0);
  const line = history.at(-1)!.id;
  const offer = { chat: id, line, index: 0 };
  const results = async () =>
    (await getChat(id))!.messages.at(-1)!.trail!.chatOffers!.map((row) => row.result);
  const child = await createChat({ offer });
  assert.deepEqual(await results(), [child.id, undefined]);
  await assert.rejects(createChat({ offer }));
  await assert.rejects(dismissChatOffers(id, line, [1, 0]));
  assert.deepEqual(await results(), [child.id, undefined]);
  await dismissChatOffers(id, line, [1]);
  await assert.rejects(createChat({ offer: { ...offer, index: 1 } }));
  assert.deepEqual(await results(), [child.id, 'dismissed']);
  const fork = await createChat({ forkLine: history[0].id });
  const copied = (await getChat(fork.id))!.messages;
  assert.deepEqual(
    copied.map((l) => l.text),
    [history[0].text]
  );
  assert.notEqual(copied[0].id, history[0].id);
  assert.equal(
    (await mem.db.query('select others_read from chat_messages where id=$1', [copied[0].id]))
      .rows[0].others_read,
    true
  );
  assert.equal(fork.context, null);
  await mem.db.query(
    `insert into chat_messages(id,chat_id,role,text,trail,created_at)
    values ('internal',$1,'you','Background update','{"internalPrompt":true}',now()-interval '1 day')`,
    [id]
  );
  const throughAnswer = await createChat({ forkLine: history.at(-1)!.id });
  const lines = (await getChat(throughAnswer.id))!.messages;
  assert.deepEqual(
    lines.map((l) => l.text),
    history.map((l) => l.text)
  );
  assert.ok(lines.every((l) => !l.trail));
  await assert.rejects(createChat({ forkLine: 'internal' }));
  await assert.rejects(createChat({ forkLine: 'missing' }));
  await mem.db.query('update chats set title_private=true where id=$1', [id]);
  await assert.rejects(createChat({ forkLine: history[0].id }));
});
