// Import after useThrowawayHome. These fixtures use the real run/task store,
// access checks and tool dispatch. Tests can bound the dispatch queue to
// inspect transitions without sending requests to a provider.
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { memory } from '@uuli/memory';
import type { RunEnvelope } from '#lib/server/workflows/envelope.ts';
import type { Run, Step, Task } from '#lib/server/workflows/store-types.ts';
import { createChat } from '#lib/server/chats.ts';
import { openTurn, closeTurn } from '#lib/server/live/turn.ts';
import { ownWords } from '#lib/server/chat/own-words.ts';
import { idOf } from '#lib/server/chat-models.ts';
import { envelopePermissions } from '#lib/server/live/worker-grants.ts';
import { workers } from '#lib/server/workflows/active.ts';
import { cancelWake } from '#lib/server/workflows/wakeups.ts';
import { insertWorker, tasksFor, queueIdle } from '#lib/server/workflows/runner.ts';

import { agent } from './worker-profile.ts';
export { agent };
export const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
export const provider = { cli: agent.cli, profileId: idOf(agent) };
export const plan: RunEnvelope = {
  version: 1,
  posture: 'plan',
  approvedProviders: [provider],
  maxConcurrency: 2,
  allowLocalPreviews: false
};
export const mem = await memory();
export const { db } = mem;
export function step(
  parent: string,
  scope: RunEnvelope,
  name = 'Review',
  id: string = randomUUID()
): Step {
  return {
    id,
    name,
    role: 'custom',
    briefTemplate: 'Review the rough draft.',
    goal: name,
    interaction: 'autonomous',
    parallelism: 'single',
    gate: 'auto',
    workspace: { mode: 'new_worktree' },
    dependsOn: [],
    workers: [{ id: 'reviewer', instructions: 'Review', target: { ...provider, mode: 'plan' } }],
    envelope: scope,
    permissions: envelopePermissions(parent, [], scope)
  };
}
export async function parentTurn(t: TestContext, parent: string) {
  const line = randomUUID(),
    question = 'Check on the team.';
  await db.query("insert into chat_messages(id,chat_id,role,text) values($1,$2,'you',$3)", [
    line,
    parent,
    question
  ]);
  const turn = openTurn({
    agent,
    chat: parent,
    firstLine: 1,
    access,
    now: new Date(),
    question,
    list: { chat: parent, line, own: ownWords(question), done: [] }
  })!;
  turn.canStartChats = true;
  t.after(() => closeTurn(turn));
  return turn;
}

export async function team(
  t: TestContext,
  statuses: Task['status'][] = ['running'],
  parent?: string,
  scope: RunEnvelope = plan,
  folder?: string
) {
  parent ??= (await createChat({ folder })).id;
  const id = randomUUID();
  const run = (
    await db.query<Run>(
      "insert into workflow_runs(id,parent_chat_id,title,status,stages,folder_id) values($1,$2,'Draft','running','[]',$3) returning *",
      [id, parent, folder ?? null]
    )
  ).rows[0];
  const children: string[] = [];
  // Several inserts can share a timestamp and would then sort by random UUID.
  // Keep fixture order stable, including when a real worker is appended later.
  const first = Date.now() - statuses.length;
  for (const [i, status] of statuses.entries()) {
    const stage = step(parent, scope, 'Review ' + (i + 1));
    if (i) delete stage.envelope;
    if (folder) stage.permissions = envelopePermissions(parent, [folder], scope);
    await insertWorker(db, run, stage);
    const child = (await createChat({ folder, context: 'handoff:' + parent })).id;
    children.push(child);
    await db.query(
      'update workflow_tasks set child_chat_id=$2,status=$3,created_at=$4 where id=$1',
      [stage.id, child, status, new Date(first + i)]
    );
  }
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    id,
    JSON.stringify(run.stages)
  ]);
  const tasks = () => tasksFor(db, id);
  const current = async () =>
    (await db.query<Run>('select * from workflow_runs where id=$1', [id])).rows[0];
  const rows = await tasks();
  t.after(async () => {
    cancelWake(id);
    for (let i = 0; i < 400 && !queueIdle(); i++) await delay(10);
    for (const child of children) workers.delete(child);
    await db.query("update workflow_runs set status='cancelled' where id=$1", [id]);
  });
  return { parent, run, id, rows, current, tasks };
}
