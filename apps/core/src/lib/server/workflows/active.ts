import type { HandoffReceipt } from '@uuli/contract';
import type { Task, Run } from './store-types.ts';
export interface Worker {
  liveSteps?: () => import('../../chats/progress.ts').Step[];
  liveTurn?: WeakRef<import('../live/turn.ts').LiveTurn>;
  activity?: { tool: string; at: number; outcome: string; output?: string }[];
  teamUpdate?: boolean;
  previewProof?: import('../live/preview-delivery.ts').PreviewProof;
  steer?: import('../ai/steering.ts').Steer;
  releaseGrant?: () => void;
  assignment?: string;
  reference?: string;
  referenceFailure?: import('./errors.ts').WorkflowError;
  turnSession?: string;
  restartSession?: string;
  modeChange?: 'pause' | 'restart';
  blocked?: string;
  // These only belong to this attempt, even when a later pass reuses its chat.
  unanswered?: boolean;
  pendingInput?: () => boolean;
  checks?: HandoffReceipt['checks'];
  controller?: AbortController;
  answerQuestion?: (quote: string) => boolean;
  task: Task;
  run: Run;
  report?: Partial<HandoffReceipt>;
  proposal?: {
    summary: string;
    criteriaMet: string[];
    artifactTitle: string;
    artifactContent: string;
    builds?: import('@uuli/contract').BuildSlice[];
  };
}
// A worker can deliver the result before its provider sends the final chat message.
export function terminalReport(worker: Worker) {
  const report = worker.report;
  if (worker.blocked || worker.unanswered || worker.pendingInput?.() || !report?.summary?.trim())
    return;
  if (report.outcome === 'completed' || (report.outcome === 'findings' && report.findings?.length))
    return report.summary;
}

// Both sides of a Dev reload must see and cancel the same worker.
const workerKey = Symbol.for('uuli.workers');
const host = globalThis as typeof globalThis & { [workerKey]?: Map<string, Worker> };
export const workers = (host[workerKey] ??= new Map<string, Worker>());

// An explicit preview handoff can use the session's reviewed launch settings.
export function previewWorker(worker: Worker) {
  return worker.run.stages[worker.run.current_stage_index]?.handoff?.preview === true;
}

export function replyToWorker(parent: string, task: string, quote: string, run?: string) {
  for (const worker of workers.values()) {
    if (
      worker.run.parent_chat_id !== parent ||
      (run !== undefined && worker.run.id !== run) ||
      worker.task.id !== task ||
      worker.controller?.signal.aborted
    )
      continue;
    if (!Object.values(worker.run.artifacts).some((a) => a.alignedByUser && a.content === quote))
      return false;
    return worker.answerQuestion?.(quote) ?? false;
  }
  return false;
}
