// The Organize page's calls to Uuli's core, and the words it shows for sizes and skips.
import { send } from '#lib/api.ts';
import { platform } from '#lib/platform.svelte.ts';
import type {
  ApplyResult,
  Approval,
  JournalBatch,
  PlanView,
  SkippedFile,
  UndoResult
} from './types.ts';
import { why } from './words.ts';

/**
 * Apply and Show in Finder read the answer whatever its status: apply's refusals carry the line the
 * card shows, and Finder's answer says whether the file was shown.
 */
async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return (await r.json()) as T;
}

export const organize = {
  plan: async () => (await (await fetch('/api/organize/plan')).json()) as PlanView,
  /** Organize's own History: moves and the Trash, never a draft. */
  journal: async () =>
    (
      (await (await fetch('/api/organize/journal?only=organize')).json()) as {
        batches: JournalBatch[];
      }
    ).batches,
  apply: (approval: Approval) => post<ApplyResult>('/api/organize/apply', approval),
  /** Throws when the core refuses, so the page can say nothing came back. */
  undo: (batchId: string) => send<UndoResult>('/api/organize/undo', 'POST', { batchId }),
  finder: async (id: string) => (await post<{ ok: boolean }>('/api/organize/finder', { id })).ok
};

export function size(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} KB`;
}

export function files(n: number): string {
  return n === 1 ? '1 file' : `${n} files`;
}

/** "2 left where they are: 1 open in an app, 1 locked in Finder." */
export function skippedWords(skipped: SkippedFile[]): string {
  if (skipped.length === 0) return '';
  const WHY = why(platform.words);
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(WHY[s.reason], (counts.get(WHY[s.reason]) ?? 0) + 1);
  const parts = [...counts].map(([why, n]) => `${n} ${why}`);
  return `${files(skipped.length)} left where ${skipped.length === 1 ? 'it is' : 'they are'}: ${parts.join(', ')}.`;
}

/**
 * A folder by its own name: "Downloads" for "/Users/sam/Downloads". A place already written from
 * home ("Documents/Tidewick") stays as it is. The full path goes in a `title`.
 */
export function place(path: string): string {
  return path.startsWith('/') ? (path.split('/').filter(Boolean).pop() ?? path) : path;
}
