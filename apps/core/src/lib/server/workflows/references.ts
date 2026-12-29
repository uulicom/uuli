import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory } from '@uuli/memory';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import type { ChatBatch } from '../../permits/types.ts';
import { MAX_BYTES } from '../../chats/attachments.ts';
import { fitsChat, type PictureSize } from '../attachment-limits.ts';
import type { ChatAttachment } from '../chat-attachments.ts';
import { earlierFiles, canReadImage, type ChatFile } from '../chat-files.ts';
import { idOf } from '../chat-models.ts';
import { record } from '../diagnostics.ts';
import type { LiveTurn } from '../live/turn.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { workers, type Worker } from './active.ts';
import { visibleRun } from './autonomy.ts';
import { WorkflowError } from './errors.ts';
import type { Run, Task } from './store-types.ts';

const same = (a: ChatFile, b: ChatFile) => a.line === b.line && a.slot === b.slot;

// Only the server chooses candidate rows. The model never supplies a file ID.
export async function offerReferences(turn: LiveTurn, run?: Run, reviewEarlierFiles = false) {
  if (turn.guest || !turn.chat || !turn.list?.line) return;
  const shared = run?.stages[0]?.teamFiles ?? [];
  const current = await earlierFiles(turn.chat, turn.attachmentLines ?? [turn.list.line]);
  const recent =
    run && !reviewEarlierFiles && !current.length
      ? []
      : (turn.snapshots ?? []).filter((f) => !f.team).reverse();
  const references = [...current, ...recent.filter((f) => !current.some((s) => same(f, s)))].filter(
    (f) => !shared.some((s) => same(f, s))
  );
  if (!references.length) return;
  return {
    references,
    labels: references.map(({ line, slot, marker, sent }) => ({
      marker,
      sent,
      current: current.some((f) => f.line === line),
      ...(marker.startsWith('[#Image ') && { image: 'upload-' + line + '-' + slot })
    }))
  };
}

export function showReferences(
  batch: ChatBatch,
  run: Run | undefined,
  offer: Awaited<ReturnType<typeof offerReferences>>
) {
  const count = run?.stages[0]?.teamFiles?.length;
  if (count) batch.sharedFileCount = count;
  if (offer) batch.references = offer.labels;
}

// Recheck the current attempt, the approved profile and the visible family on each read.
async function checkedReferences(worker: Worker, chat: string, agent: AgentChoice) {
  const { task, run } = worker;
  const active = () => workers.get(chat) === worker && !worker.controller?.signal.aborted;
  if (
    !active() ||
    task.child_chat_id !== chat ||
    idOf(agent) !== task.target.profileId ||
    agent.cli !== task.target.cli
  )
    throw new WorkflowError('permission_denied', 'Team access changed');
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !(await fullTextAllowed(access, agent)))
    throw new WorkflowError('permission_denied', 'Team access changed');
  const {
    rows: [row]
  } = await mem.db.query<{ stages: Run['stages']; worker: Task }>(
    `
    select r.stages,to_jsonb(t) as worker from workflow_runs r
    join workflow_tasks t on t.run_id=r.id
    where r.id=$1 and r.parent_chat_id=$2 and t.id=$3 and t.child_chat_id=$4
      and t.stage_attempt=$5 and t.status='running' and r.folder_id is not distinct from $6
      and r.status in ('running','needs_user','paused_quota','interrupted')`,
    [run.id, run.parent_chat_id, task.id, chat, task.stage_attempt, run.folder_id]
  );
  if (
    !row ||
    row.worker.target.profileId !== task.target.profileId ||
    row.worker.target.cli !== agent.cli ||
    !(await visibleRun(mem.db, run))
  )
    throw new WorkflowError('permission_denied', 'Team access changed');
  const index = row.stages.findIndex((s) => s.id === task.stage_id);
  if (index < 0) throw new WorkflowError('permission_denied', 'Team access changed');
  const { checkWorker } = await import('./runner.ts');
  checkWorker({ ...run, stages: row.stages, current_stage_index: index }, row.worker);
  if (!active()) throw new WorkflowError('cancelled');
  return row.stages[0]?.teamFiles ?? [];
}

function granted(files: ChatFile[], file: ChatFile) {
  return files.some((f) => same(f, file) && f.marker === file.marker);
}

export async function teamAccess(
  worker: Worker,
  chat: string,
  agent: AgentChoice,
  file?: ChatFile
) {
  try {
    const files = await checkedReferences(worker, chat, agent);
    return !file || granted(files, file);
  } catch {
    return false;
  }
}

type Inputs = { attachments: ChatAttachment[]; snapshots: ChatFile[]; missing: boolean };

// Rebuild checked PNGs only for this call. No worker history copy, original path or upload handle.
export async function withReferences<T>(
  worker: Worker,
  chat: string,
  agent: AgentChoice,
  run: (inputs: Inputs) => Promise<T>
) {
  let files: ChatFile[] = [];
  const inputs: Inputs = { attachments: [], snapshots: [], missing: false };
  const pictures: PictureSize[] = [];
  let dir: string | undefined;
  let bytes = 0,
    textBytes = 0;
  try {
    // Use one current grant for this turn. A later approval may add
    // references but cannot substitute a different file during loading.
    files = await checkedReferences(worker, chat, agent);
    const { db } = await memory();
    for (const file of files) {
      const {
        rows: [row]
      } = await db.query<{ body: string; png: Uint8Array | null }>(
        `
        select a.body,a.png from chat_messages m join chat_attachments a on a.message_id=m.id
        where m.chat_id=$1 and m.id=$2 and m.role='you' and not m.failed and a.position_in_message=$3 and a.marker=$4`,
        [worker.run.parent_chat_id, file.line, file.slot, file.marker]
      );
      if (!row || (row.png && !canReadImage(agent, row.png))) {
        inputs.missing = true;
        continue;
      }
      inputs.snapshots.push({ ...file, team: true });
      const marker = 'Team reference ' + inputs.snapshots.length + ' ' + file.marker;
      const size = row.png?.length ?? Buffer.byteLength(row.body);
      if (bytes + size > MAX_BYTES) continue;
      if (row.png) {
        const data = Buffer.from(row.png.buffer, row.png.byteOffset, row.png.byteLength);
        const dimensions = {
          width: data.readUInt32BE(16),
          height: data.readUInt32BE(20),
          bytes: size
        };
        if (!fitsChat(agent, textBytes + 16384, [...pictures, dimensions])) continue;
        dir ??= await mkdtemp(join(tmpdir(), 'uuli-team-'));
        const path = join(dir, pictures.length + '.png');
        await writeFile(path, data, { mode: 0o600 });
        pictures.push(dimensions);
        inputs.attachments.push({ marker, text: '', picture: { ...dimensions, path } });
      } else {
        // Keep long specifications available in full via paged read_attachment.
        if (!fitsChat(agent, textBytes + size + 16384, pictures) || textBytes + size > 64000)
          continue;
        inputs.attachments.push({ marker, text: row.body });
        textBytes += size;
      }
      bytes += size;
    }
    const current = await checkedReferences(worker, chat, agent);
    if (!files.every((file) => granted(current, file)))
      throw new WorkflowError('permission_denied', 'Team access changed');
    record('chat.teamReferences', {
      outcome: inputs.attachments.length === files.length ? 'ready' : 'partial',
      files: files.length,
      images: pictures.length
    });
  } catch (error) {
    if (error instanceof WorkflowError) worker.referenceFailure = error;
    if (dir) await rm(dir, { recursive: true, force: true });
    record('chat.teamReferences', { outcome: 'unavailable', files: files.length, images: 0 });
    throw error;
  }
  try {
    return await run(inputs);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
