import { randomUUID } from 'node:crypto';
import type { Tx } from '@uuli/memory';
import type {
  RunStatus,
  TaskStatus,
  SpecialistTarget,
  StageDefinition,
  StageArtifact,
  HandoffFinding,
  HandoffReceipt,
  BuildSlice
} from '@uuli/contract';
import type { RunEnvelope } from './envelope.ts';
import type { GitSnapshot } from './git-handoff.ts';
import { WorkflowError } from './errors.ts';
import { queueSummary } from './posted.ts';
export interface Step extends StageDefinition {
  teamFiles?: import('../chat-files.ts').ChatFile[];
  envelope?: RunEnvelope;
  preset?: boolean;
  previewChat?: string;
  requestedMode?: import('./envelope.ts').Mode;
  replacesWorkerId?: string;
  refreshWorkerId?: string;
  refreshAttempt?: number;
  revision?: import('./revisions.ts').BoundRevision;
  fromWorkerId?: string;
  sharedWithWorkerId?: string;
  mergeIds?: string[];
  resultsOnly?: boolean;
  group?: { id: string; concurrency: number; max?: number };
  item?: { title: string; brief: string; index: number; count: number };
  issues?: HandoffFinding[];
  slice?: BuildSlice;
  project?: string;
  chatProject?: boolean;
  handoff?: import('./store.ts').Handoff;
  permissions?: import('../live/worker-grants.ts').WorkerPermissions;
  pull?: import('./sources.ts').Pin;
  workers: {
    id: string;
    target: SpecialistTarget;
    label?: string;
    instructions: string;
    standIn?: import('./stand-in.ts').StandIn;
  }[];
}
export interface Run {
  id: string;
  parent_chat_id: string;
  folder_id: string;
  created_at?: Date;
  workflow_id: string | null;
  status: RunStatus;
  title: string;
  stages: Step[];
  current_stage_index: number;
  artifacts: Record<string, StageArtifact>;
  version: number;
}
export interface Task {
  id: string;
  run_id: string;
  child_chat_id: string | null;
  agent_id: string;
  status: TaskStatus;
  target: SpecialistTarget;
  finished_at?: Date | null;
  stage_attempt: number;
  stage_id: string;
  receipt:
    | (HandoffReceipt & {
        error?: ReturnType<WorkflowError['toJSON']>;
        diff?: GitSnapshot['diffStats'];
      })
    | null;
  title: string;
  brief: string;
  goal: string;
  workspace: StageDefinition['workspace'] & {
    claim?: string;
    snapshot?: GitSnapshot;
    supersededBy?: string;
    selection?: import('./revisions.ts').Revision;
    inputs?: { workerId: string; attempt: number; commit?: string }[];
    preview?: import('../live/preview-delivery.ts').DeliveredPreview;
    unstarted?: boolean;
    contextLeftPct?: number;
    consecutiveFailures?: number;
    rework?: { reviewerId: string; builderIds: string[] };
    returnedTo?: string[];
    recovery?: { wasQueued: boolean; priorReply?: boolean; dirty?: boolean; headChanged?: boolean };
    quotaProbe?: number;
    messages?: string[];
    integrated?: boolean;
    conflicts?: string[];
    checkout?: string;
    resumeFrom?: string;
    pass?: { blockers: HandoffFinding[]; focusLength: number; originalLength: number };
  };
}

// An unbound launch failure has no child content. Any other orphaned
// receipt can contain text from a chat that has since been deleted.
export const orphanedReceipt = `(t.child_chat_id is null and t.receipt is not null
  and t.workspace->>'unstarted' is distinct from 'true')`;

export async function event(tx: Tx, run: string, kind: string, data: unknown, task?: string) {
  await tx.query(
    'insert into workflow_events(id,run_id,task_id,kind,payload) values($1,$2,$3,$4,$5)',
    [randomUUID(), run, task ?? null, kind, JSON.stringify(data)]
  );
}

export async function locked(tx: Tx, id: string) {
  const r = await tx.query<Run>('select * from workflow_runs where id=$1 for update', [id]);
  return r.rows[0] as Run | undefined;
}

export async function transition(
  tx: Tx,
  run: Run,
  status: RunStatus,
  index = run.current_stage_index,
  notify = true
) {
  const r = await tx.query(
    `update workflow_runs set status=$3,current_stage_index=$4,artifacts=$5,version=version+1,
     updated_at=now() where id=$1 and version=$2 returning version`,
    [run.id, run.version, status, index, JSON.stringify(run.artifacts)]
  );
  if (!r.rows.length)
    throw new WorkflowError('worker_busy', 'The team changed. Check the latest progress.');
  await event(tx, run.id, status, { index });
  if (notify) await queueSummary(tx, run, status);
}
