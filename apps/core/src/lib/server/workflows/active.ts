import type { HandoffReceipt } from '@uuli/contract';
import type { Task, Run } from './engine.ts';
export interface Worker {
  assignment?: string;
  reference?: string;
  turnSession?: string;
  restartSession?: string;
  modeChange?: 'pause' | 'restart';
  blocked?: string;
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
export const workers = new Map<string, Worker>();

// Only the worker named in a reviewed preview handoff may request a managed start.
export function previewWorker(worker: Worker) {
  return worker.run.stages[worker.run.current_stage_index]?.handoff?.preview === true;
}

export function replyToWorker(parent: string, task: string, quote: string) {
  for (const worker of workers.values()) {
    if (
      worker.run.parent_chat_id !== parent ||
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
