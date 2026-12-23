import type { HandoffReceipt, SpecialistTarget, StageArtifact } from '@uuli/contract';
import { fenceBody, maskRuns, type Mask } from '../their-words.ts';

// Mission Control and both parent reads use the same ledger accounting. Never
// attribute the run's orchestration calls (task_id is null) to a worker.
export const usageColumns = `coalesce(sum(e.tokens),0)::float8 as tokens,
        coalesce(sum(e.input_tokens),0)::float8 as "inputTokens",
        coalesce(sum(e.output_tokens),0)::float8 as "outputTokens",
        coalesce(sum(e.cache_read_tokens),0)::float8 as "cacheReadTokens",
        coalesce(sum(e.cache_write_tokens),0)::float8 as "cacheWriteTokens",
        coalesce(sum(e.ms),0)::float8 as ms`;

export const workerRead = `cross join lateral (
  select t.id as task, t.stage_id as stage, t.stage_attempt as attempt,
    t.child_chat_id as "childChatId", t.agent_id as "agentId", t.status as state,
    t.target,t.receipt,coalesce(t.started_at,t.created_at) as "startedAt",
    t.finished_at as "finishedAt",t.workspace->>'checkout' as checkout,
    (select to_jsonb(u)-'ms' from (select ${usageColumns} from egress e
      where e.task_id=t.id and e.run_id=t.run_id) u) as usage
) w`;

export type WorkerRead = {
  task: string;
  stage: string;
  attempt: number;
  childChatId: string | null;
  agentId: string | null;
  state: string;
  target: SpecialistTarget | null;
  receipt: HandoffReceipt | null;
  startedAt: string | Date;
  finishedAt: string | Date | null;
  checkout: string | null;
  usage: {
    tokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
};

// Explicitly project safe fields. Keep profile IDs, workspace roots, file lists
// and commit contents out of the parent prompt.
export function measured(row: WorkerRead) {
  const {
    task,
    stage,
    attempt,
    childChatId,
    agentId,
    state,
    target,
    receipt,
    startedAt,
    finishedAt,
    usage
  } = row;
  return {
    task,
    stage,
    attempt,
    childChatId,
    agentId,
    state,
    provider: target?.cli ?? null,
    model: target?.model ?? null,
    effort: target?.effort ?? null,
    mode: target?.mode ?? null,
    startedAt,
    finishedAt,
    durationMs: Math.max(
      0,
      (finishedAt ? new Date(finishedAt).getTime() : Date.now()) - new Date(startedAt).getTime()
    ),
    usage,
    branch: receipt?.branch ?? null,
    outcome: receipt?.outcome ?? null,
    checks: (receipt?.checks ?? []).map(({ name, passed, detail }) => ({
      name,
      passed,
      detail: detail?.slice(0, 300)
    })),
    findingsCount: receipt?.findings?.length ?? 0,
    guidance: receipt?.guidance?.slice(0, 600)
  };
}

// Handle prose before JSON encoding so a fence lookalike or a URL never
// consumes adjacent fields. The normal gate still checks the entire result.
export function workerJson(data: unknown, mask?: Mask) {
  return JSON.stringify(data, (_, value) => {
    if (typeof value !== 'string') return value;
    const text = fenceBody(value)
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi, '[private key]')
      .replace(
        /\b(?:bearer\s+|(?:[\w-]*(?:api[_-]?key|password|secret|token))["']?\s*[:=]\s*)["']?[^\s"',}]+|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{12,}/gi,
        '[credential]'
      )
      .replace(/https?:\/\/\S+@\S+/gi, '[private link]')
      .replace(/(^|[\s("'=])(?:~?\/|[A-Za-z]:[\\/]|\\\\)[^\s"']+/g, '$1[local path]');
    return mask ? maskRuns(text, mask) : text;
  });
}

export function workerStatus(
  row: WorkerRead & {
    run: string;
    runTitle: string;
    chatTitle: string;
    artifacts: Record<string, StageArtifact>;
  },
  seen: Set<string>
) {
  const { run, runTitle, chatTitle, receipt, artifacts } = row;
  const result = workerJson({
    run,
    runTitle,
    chatTitle,
    ...measured(row),
    summary: receipt?.summary?.slice(0, 2000),
    pullRequest: receipt?.pullRequest,
    previewUrls: receipt?.previewUrls,
    artifacts: seen.has(run) ? undefined : artifacts
  });
  seen.add(run);
  return result;
}
