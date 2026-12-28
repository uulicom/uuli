import { randomUUID, createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import { restartChats } from './chats.ts';
import { restartDecisions } from './ai/permits.ts';
import { restartPreviews } from './live/dev-server.ts';
import { workers } from './workflows/active.ts';
import { cancelRun, queueIdle } from './workflows/runtime.ts';
import { sendsPending } from './ready/index.ts';
import { updateGate } from './updates.ts';
import { RestartReview, type Job } from './restart-review.ts';

export const review = new RestartReview();
const instances = new WeakMap<object, string>();
function key(instance: object, extra?: unknown) {
  let id = instances.get(instance);
  if (!id) {
    id = randomUUID();
    instances.set(instance, id);
  }
  return extra
    ? createHash('sha256')
        .update(JSON.stringify([id, extra]))
        .digest('hex')
    : id;
}

// A worker's snapshot may predate a handoff. Use the same current revision
// and parent check as the run's Cancel action. One row owns all child tasks.
async function runs(): Promise<Job[]> {
  if (queueIdle() && !workers.size) return [];
  const { db } = await memory();
  const { rows } = await db.query<{
    id: string;
    version: number;
    parent_chat_id: string;
    title: string;
  }>(`
    select r.id,r.version,r.parent_chat_id,r.title from workflow_runs r
    where r.status in ('running','aligning') and r.stages->0->'workers' is not null
      and exists (select 1 from workflow_tasks t where t.run_id=r.id and t.status in ('queued','running'))
    order by r.id`);
  return rows.map((r) => ({
    kind: 'run',
    chat: r.parent_chat_id,
    label: r.title,
    key: 'run-' + r.id + '-' + r.version,
    stop: () => cancelRun(r.id, r.version, undefined, r.parent_chat_id)
  }));
}

export async function restartJobs(busy: () => boolean): Promise<Job[]> {
  const jobs = await runs();
  for (const t of restartChats()) {
    if (workers.has(t.chat)) continue;
    jobs.push({
      kind: 'agent',
      chat: t.chat,
      key: key(t.instance, [t.line, t.queued]),
      queued: t.queued.length,
      provider: t.provider,
      stop: t.stop
    });
  }
  for (const p of restartPreviews())
    jobs.push({
      kind: 'preview',
      chat: p.chat,
      label: p.label,
      key: key(p.instance),
      stop: p.stop
    });
  const owned = new Set(jobs.map((j) => j.chat));
  for (const d of restartDecisions()) {
    if (!d.chat || (!workers.has(d.chat) && !owned.has(d.chat)))
      jobs.push({
        kind: 'approval',
        chat: d.chat ?? undefined,
        key: key(d.instance),
        stop: d.stop
      });
  }
  if (sendsPending()) jobs.push({ kind: 'send', key: 'send' });
  if (updateGate.writes && !jobs.length) jobs.push({ kind: 'save', key: 'save' });
  if (!jobs.length && busy()) jobs.push({ kind: 'finishing', key: 'finishing' });
  return jobs.concat(review.terminals());
}
