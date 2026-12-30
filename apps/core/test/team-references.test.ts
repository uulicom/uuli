import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PNG } from 'pngjs';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
useThrowawayHome('team-references', { scan: true });
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const { db, mem, access, parentTurn, team, agent } = await import('./worker-fixture.ts');
const { createChat, say } = await import('#lib/server/chats.ts');
const { earlierFiles, saveFiles, readAttachment } = await import('#lib/server/chat-files.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { toolThrough } = await import('./tool-notes.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { workflowUsage } = await import('#lib/server/ai/ledger.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { answerHandoff } = await import('#lib/server/workflows/proposals.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const { drain, tasksFor, workerCapacity } = await import('#lib/server/workflows/runner.ts');
const { cancelWake } = await import('#lib/server/workflows/wakeups.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { teamStatus } = await import('#lib/server/workflows/team-context.ts');
const models = await import('@uuli/models');
models.useEmbedder(ownAxes());
models.useReactor(async () => null);
after(() => {
  useCliRunner(null);
  models.useEmbedder(null);
  models.useReactor(null);
});
await mem.setSetting('access', access);
const request = { who: { provider: 'claude' }, task: 'Inspect the garden plan.', worktree: 'none' };

const { commitProposal } = await import('#lib/server/workflows/proposals.ts');
test('the approved team and its later reviewer get checked pixels, text, posts and complete handoffs without copying parent files', async (t) => {
  const { id } = await createChat({});
  const old = await parentTurn(t, id);
  await saveFiles(db, old.list!.line!, [{ marker: '[#File 1]', text: 'Private old document' }]);
  const turn = await parentTurn(t, id);
  turn.snapshots = await earlierFiles(id, [old.list!.line!]);
  const png = PNG.sync.write(new PNG({ width: 48, height: 48 }));
  await saveFiles(db, turn.list!.line!, [
    {
      marker: '[#Image 1]',
      text: '',
      picture: { width: 48, height: 48, bytes: png.length, path: '/never-open' },
      transfer: () => ({ data: png, contentType: 'image/png', extension: 'png' })
    },
    { marker: '[#File 2]', text: 'Garden requirements violet trellis' },
    { marker: '[#File 3]', text: 'Rows of flowers. '.repeat(5000) + 'end of specification' }
  ]);
  const offered = await orchestration(turn, 'spawn_worker', request);
  assert.ok(offered.waiting, JSON.stringify(offered));
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const card = permitAsks().find((a) => a.chat === id)!;
  assert.deepEqual(
    card.chats?.references?.map((f) => f.current),
    [true, true, true, false]
  );
  assert.doesNotMatch(JSON.stringify(card), /violet trellis|Private old document|never-open/);
  await mem.setSetting('maxConcurrentWorkers', 0);
  const choice = { selected: [0], envelope: card.chats!.envelope! };
  for (const bad of [undefined, [0, 4], [1, 1], [-1], ['0']])
    assert.equal(
      await answerHandoff(card.id, card.code, true, { ...choice, shareFiles: bad }),
      false
    );
  assert.equal(
    await answerHandoff(card.id, card.code, true, { ...choice, shareFiles: [0, 1, 2] }),
    'started'
  );
  const runId = (
    await db.query<{ id: string }>('select id from workflow_runs where parent_chat_id=$1', [id])
  ).rows[0].id;
  t.after(async () => {
    cancelWake(runId);
    await db.query("update workflow_runs set status='cancelled' where id=$1", [runId]);
  });
  const [first] = await tasksFor(db, runId);
  const postId = randomUUID();
  const parentId = randomUUID();
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'you',$5,$3),($4,$2,'you','Unrelated parent words',null)",
    [
      postId,
      id,
      JSON.stringify({ teamRun: runId, teamNonce: randomUUID() }),
      parentId,
      'Make the gate green. ' + 'Maple. '.repeat(1200) + 'Plant two more trees.'
    ]
  );
  const newTurn = await parentTurn(t, id);
  const later = await orchestration(newTurn, 'spawn_worker', {
    ...request,
    runId,
    task: 'Review garden.',
    afterWorkerIds: [first.id]
  });
  assert.match(JSON.stringify(later), /queued/);
  const seen: { prompt: string; image?: string; read: string; updates: string; details: string }[] =
    [];
  const errors: unknown[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      const task = workflowUsage.getStore()?.taskId;
      if (!task) return { text: 'Thanks.' };
      try {
        const image = run.images?.[0];
        if (image) assert.deepEqual(readFileSync(image), png);
        const read = await toolThrough(run, 'read_attachment', { number: 3, offset: 80000 });
        const updates = await toolThrough(run, 'handoff_status', {});
        assert.ok(updates.includes(postId));
        const last = await toolThrough(run, 'handoff_status', { postId, offset: 8000 });
        assert.match(last, /Plant two more trees/);
        const hidden = await toolThrough(run, 'handoff_status', { postId: parentId });
        assert.doesNotMatch(hidden, /Unrelated parent words/);
        const details = await toolThrough(run, 'handoff_status', { workerId: first.id });
        seen.push({
          prompt: JSON.stringify([run.input, run.chatInput?.system, run.args]),
          image,
          read,
          updates,
          details
        });
      } catch (error) {
        errors.push(error);
      }
      return {
        text:
          task === first.id ? 'Flower bed. '.repeat(290) + 'Blue planter detail' : 'All checked.'
      };
    }).runner
  );
  await mem.setSetting('maxConcurrentWorkers', 2);
  await drain();
  for (let i = 0; i < 500; i++) {
    if (
      (await tasksFor(db, runId)).every((t) => !['queued', 'running'].includes(t.status)) &&
      !workerCapacity().active
    )
      break;
    await delay(15);
  }
  cancelWake(runId);
  const tasks = await tasksFor(db, runId);
  assert.deepEqual(errors, []);
  assert.equal(seen.length, 2, JSON.stringify(tasks.map((t) => [t.status, t.receipt?.error])));
  for (const item of seen) {
    assert.ok(item.image && !existsSync(item.image));
    assert.match(item.prompt, /violet trellis/);
    assert.match(item.prompt, /Make the gate green/);
    assert.doesNotMatch(item.prompt, /Private old document|Unrelated parent words|never-open/);
    assert.match(item.read, /end of specification/);
    assert.match(item.updates, /Make the gate green/);
    assert.doesNotMatch(item.updates, /Unrelated parent words/);
  }
  assert.match(seen[1].prompt, /Blue planter detail/);
  assert.match(seen[1].details, /Blue planter detail/);
  const summary = await orchestration(newTurn, 'check_workers', { runId });
  assert.match(JSON.stringify(summary), /resultFor/);
  const evidence = await orchestration(newTurn, 'check_workers', { runId, resultFor: first.id });
  assert.match(JSON.stringify(evidence), /Blue planter detail/);
  assert.equal(
    (
      await db.query(
        'select 1 from chat_attachments a join chat_messages m on m.id=a.message_id where m.chat_id=any($1::text[])',
        [tasks.map((t) => t.child_chat_id)]
      )
    ).rows.length,
    0
  );
});

test('only a current authorized worker can reopen a team reference or read results, even for sibling runs', async (t) => {
  const own = await team(t),
    other = await team(t, ['running'], own.parent);
  const source = await parentTurn(t, own.parent);
  await saveFiles(db, source.list!.line!, [{ marker: '[#File 1]', text: 'Selected garden plan' }]);
  const [file] = await earlierFiles(own.parent, [source.list!.line!]);
  own.run.stages[0].teamFiles = [file];
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    own.id,
    JSON.stringify(own.run.stages)
  ]);
  for (const a of [own, other]) {
    const task = a.rows[0],
      chat = task.child_chat_id!;
    const turn = await parentTurn(t, chat);
    turn.snapshots = [{ ...file, team: true }];
    const worker = { task, run: a.run, controller: new AbortController() };
    workers.set(chat, worker);
    turn.teamWorker = worker;
    const read = () => readAttachment(turn, 1, 0, true);
    if (a === own) {
      assert.match(JSON.stringify(await read()), /Selected garden plan/);
      assert.equal((await teamStatus(turn, other.rows[0].id)).refused, true);
      const wrong = { ...turn, agent: { ...agent, profileDir: '/another' } };
      assert.equal((await readAttachment(wrong, 1, 0, true)).refused, true);
      await mem.setSetting('access', { ...access, privateMode: true });
      assert.equal((await read()).refused, true);
      await mem.setSetting('access', access);
      worker.controller.abort();
    }
    assert.equal((await read()).refused, true);
    workers.delete(chat);
    assert.equal((await teamStatus(turn)).refused, true);
  }
});

test('a new file during a live assignment waits for review and reaches its next turn without changing mode', async (t) => {
  await mem.setSetting('maxConcurrentWorkers', 2);
  const a = await team(t, ['queued']);
  const turn = await parentTurn(t, a.parent);
  await saveFiles(db, turn.list!.line!, [
    { marker: '[#File 1]', text: 'Updated archway drawing' },
    { marker: '[#File 2]', text: 'Excluded plant inventory' }
  ]);
  turn.attachmentLines = [turn.list!.line!];
  const gate = Promise.withResolvers<void>();
  const prompts: string[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      if (!workflowUsage.getStore()?.taskId) return { text: 'Summary.' };
      prompts.push(JSON.stringify([run.input, run.args, run.chatInput]));
      await gate.promise;
      return { text: 'Checked.' };
    }).runner
  );
  try {
    await drain();
    for (let i = 0; i < 300 && !prompts.length; i++) await delay(15);
    assert.equal(prompts.length, 1);
    const result = await orchestration(turn, 'message_worker', {
      runId: a.id,
      workerId: a.rows[0].id,
      message: 'Check the new dimensions.'
    });
    assert.ok(result.waiting, JSON.stringify(result));
    assert.equal((await a.current()).stages[0].teamFiles, undefined);
    assert.equal((await a.tasks())[0].workspace.messages, undefined);
    if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
    closeTurn(turn);
    const card = permitAsks().find((ask) => ask.chat === a.parent)!;
    assert.equal(card.chats!.references?.length, 2);
    assert.equal(
      await answerHandoff(card.id, card.code, true, {
        selected: [0],
        envelope: card.chats!.envelope,
        shareFiles: [0]
      }),
      'started'
    );
    assert.equal((await a.current()).stages[0].teamFiles?.length, 1);
    assert.equal((await a.tasks())[0].target.mode, 'plan');
    assert.equal(prompts.length, 1);
  } finally {
    gate.resolve();
  }
  for (let i = 0; i < 300 && (prompts.length < 2 || workerCapacity().active); i++) await delay(15);
  cancelWake(a.id);
  const [task] = await a.tasks();
  assert.equal(task.status, 'completed', JSON.stringify(task.receipt?.error));
  assert.equal(task.child_chat_id, a.rows[0].child_chat_id);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /Updated archway drawing/);
  assert.match(prompts[1], /Check the new dimensions/);
  assert.match(prompts[1], /Updated archway drawing/);
  assert.doesNotMatch(prompts[1], /Excluded plant inventory/);
});

test('Claude proposes a Codex teammate from the current chat request and Codex receives its approved photo and earlier spec', async (t) => {
  const home = process.env.UULI_SCAN_HOME!;
  const profile = join(home, '.codex');
  mkdirSync(profile);
  writeFileSync(join(profile, 'config.toml'), '');
  writeFileSync(join(home, 'bin', 'codex'), '', { mode: 0o700 });
  await mem.setSetting('dev-ai:codex:' + profile, true);
  const { id } = await createChat({});
  useCliRunner(fakeCli(async () => ({ text: 'I have the specification.' })).runner);
  await say(id, 'Here is the spec [#File 1].', {
    attachments: [{ marker: '[#File 1]', text: 'Grape arbor dimensions' }]
  });
  const path = join(home, 'example.png');
  const data = PNG.sync.write(new PNG({ width: 40, height: 40 }));
  writeFileSync(path, data);
  const images: Buffer[] = [];
  const prompts: string[] = [];
  const runners: string[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      if (!workflowUsage.getStore()?.taskId) {
        if (!runners.length && run.images?.length) {
          runners.push(run.cli);
          await toolThrough(run, 'spawn_worker', { ...request, who: { provider: 'codex' } });
        }
        return { text: 'Review the team proposal.' };
      }
      runners.push(run.cli);
      if (run.images?.length) images.push(readFileSync(run.images[0]));
      prompts.push(JSON.stringify([run.input, run.args, run.chatInput?.system]));
      return { text: 'Checked the design.' };
    }).runner
  );
  await say(id, 'Have Codex check [#Image 1] against my earlier specification.', {
    attachments: [
      {
        marker: '[#Image 1]',
        text: '',
        picture: { width: 40, height: 40, path, bytes: data.length },
        transfer: () => ({ data, extension: 'png', contentType: 'image/png' })
      }
    ]
  });
  const card = permitAsks().find((a) => a.chat === id);
  assert.ok(card?.chats);
  assert.deepEqual(
    card.chats.references?.map((f) => f.current),
    [true, false]
  );
  assert.ok(card.chats.references?.[0].image?.startsWith('upload-'));
  assert.equal(
    await answerHandoff(card.id, card.code, true, {
      envelope: card.chats.envelope,
      selected: [0],
      shareFiles: [0, 1]
    }),
    'started'
  );
  const runId = (
    await db.query<{ id: string }>('select id from workflow_runs where parent_chat_id=$1', [id])
  ).rows[0].id;
  t.after(async () => {
    cancelWake(runId);
    await db.query("update workflow_runs set status='cancelled' where id=$1", [runId]);
  });
  for (let i = 0; i < 300; i++) {
    if (
      !workerCapacity().active &&
      !['queued', 'running'].includes((await tasksFor(db, runId))[0].status)
    )
      break;
    await delay(15);
  }
  const [done] = await tasksFor(db, runId);
  assert.equal(done.status, 'completed', JSON.stringify(done.receipt?.error));
  assert.deepEqual(runners, ['claude', 'codex']);
  assert.deepEqual(images, [data]);
  assert.match(prompts[0], /Grape arbor dimensions/);
  assert.doesNotMatch(prompts[0], /example\.png/);
});

test('parallel requests for an earlier spec get one review and a separate follow-up for each teammate', async (t) => {
  const a = await team(t, ['running', 'running']);
  const old = await parentTurn(t, a.parent);
  await saveFiles(db, old.list!.line!, [{ marker: '[#File 1]', text: 'Earlier spec' }]);
  const turn = await parentTurn(t, a.parent);
  turn.snapshots = await earlierFiles(a.parent, [old.list!.line!]);
  turn.attachmentLines = [];
  const messages = ['Check the gate.', 'Check the arbor.'];
  const replies = await Promise.all(
    a.rows.map((task, i) =>
      orchestration(turn, 'message_worker', {
        runId: a.id,
        workerId: task.id,
        message: messages[i],
        reviewEarlierFiles: true
      })
    )
  );
  assert.ok(
    replies.every((r) => r.waiting),
    JSON.stringify(replies)
  );
  assert.equal(permitAsks().filter((ask) => ask.chat === a.parent).length, 0);
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const cards = permitAsks().filter((ask) => ask.chat === a.parent);
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.chats?.tasks.length, 2);
  assert.deepEqual(
    card.chats?.references?.map((f) => f.current),
    [false]
  );
  assert.equal(
    await answerHandoff(card.id, card.code, true, {
      selected: [0, 1],
      envelope: card.chats!.envelope,
      shareFiles: [0]
    }),
    'started'
  );
  assert.equal((await a.current()).stages[0].teamFiles?.length, 1);
  assert.deepEqual(
    (await a.tasks()).map((task) => task.workspace.messages),
    messages.map((m) => [m])
  );
});
