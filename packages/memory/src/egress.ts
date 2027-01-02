// The ledger: what left this Mac for an AI, one row per request, counts only. `Memory` exposes
// these as its methods, and they are the only way the `egress` table is written.
import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import type { EgressEntry, EgressFinish, EgressStart, ToolUse, Withheld } from '@uuli/contract';

/** How long a ledger row is kept. Older rows go on the next write. */
export const EGRESS_KEEP_DAYS = 90;

/** One AI's share of the ledger since a time. */
export interface EgressTotal {
  to: string;
  calls: number;
  bytes: number;
  tokens: number;
  /** Lines the guard held back, every category added up. */
  withheld: number;
}

interface Row {
  chat_id: string | null;
  workflow_id: string | null;
  run_id: string | null;
  stage_id: string | null;
  task_id: string | null;
  agent_id: string | null;
  stage_attempt: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  cost_usd: number | null;
  id: string;
  at: Date;
  purpose: string;
  to_ai: string;
  profile: string | null;
  model: string | null;
  tools: boolean;
  bytes: number;
  tokens: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  withheld: Withheld[];
  pieces: number | null;
  ok: boolean | null;
  ms: number | null;
  tools_used: ToolUse[] | null;
}

/** The one place a ledger row's columns meet `EgressEntry`'s fields. */
function row(r: Row): EgressEntry {
  return {
    id: r.id,
    ...(r.chat_id == null ? {} : { chatId: r.chat_id }),
    ...(r.workflow_id == null ? {} : { workflowId: r.workflow_id }),
    ...(r.run_id == null ? {} : { runId: r.run_id }),
    ...(r.stage_id == null ? {} : { stageId: r.stage_id }),
    ...(r.task_id == null ? {} : { taskId: r.task_id }),
    ...(r.agent_id == null ? {} : { agentId: r.agent_id }),
    ...(r.stage_attempt == null ? {} : { stageAttempt: r.stage_attempt }),
    ...(r.cache_read_tokens == null ? {} : { cacheReadTokens: r.cache_read_tokens }),
    ...(r.cost_usd == null ? {} : { costUsd: r.cost_usd }),
    ...(r.cache_write_tokens == null ? {} : { cacheWriteTokens: r.cache_write_tokens }),
    at: r.at.toISOString(),
    purpose: r.purpose,
    to: r.to_ai,
    profile: r.profile,
    model: r.model,
    tools: r.tools,
    bytes: r.bytes,
    tokens: r.tokens,
    ...(r.input_tokens == null ? {} : { inputTokens: r.input_tokens }),
    ...(r.output_tokens == null ? {} : { outputTokens: r.output_tokens }),
    withheld: r.withheld,
    pieces: r.pieces,
    ok: r.ok,
    ms: r.ms,
    // A row written before the column has none: with tools off nothing could have run.
    toolsUsed: r.tools_used ?? (r.tools ? null : [])
  };
}

/**
 * Inside the keep window, as a condition on `at` with the days as parameter `$1`. Reads apply it
 * too, so a row past the window is not shown while nothing has been sent to prune it.
 */
const KEPT = `at >= now() - make_interval(days => $1)`;

/**
 * Records a request before it leaves and returns its id. Rows older than the keep window go in
 * the same step, so the ledger needs no job of its own to stay inside it. With tools off the AI
 * could run none, so the row says so now; with them on it cannot tell until the request ends.
 */
export async function startEgress(db: Db, start: EgressStart): Promise<string> {
  const id = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(`delete from egress where not (${KEPT})`, [EGRESS_KEEP_DAYS]);
    await tx.query(
      `insert into egress
         (id, at, purpose, to_ai, profile, model, tools, bytes, withheld, pieces, tools_used,
          chat_id, workflow_id, run_id, stage_id, task_id, agent_id, stage_attempt, acp_agent)
       values ($1, now(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        id,
        start.purpose,
        start.to,
        start.profile,
        start.model,
        start.tools,
        start.bytes,
        JSON.stringify(start.withheld),
        start.pieces,
        start.tools ? null : '[]',
        start.chatId ?? null,
        start.workflowId ?? null,
        start.runId ?? null,
        start.stageId ?? null,
        start.taskId ?? null,
        start.agentId ?? null,
        start.stageAttempt ?? null,
        start.acpAgent ?? null
      ]
    );
  });
  return id;
}

/**
 * Records how a request ended: whether it worked, what the AI said it used, how long it took and,
 * when the caller knows them, the tools it ran. Without `toolsUsed` the row keeps what its start
 * wrote.
 */
export async function finishEgress(db: Db, id: string, done: EgressFinish): Promise<void> {
  const told = done.toolsUsed !== undefined;
  // A null list is SQL null, not the JSON value null, so the mapper reads it as could not tell.
  const used = done.toolsUsed ? JSON.stringify(done.toolsUsed) : null;
  await db.query(
    `update egress set ok = $2, tokens = $3, ms = $4, input_tokens=$7, output_tokens=$8,
            cache_read_tokens=$9, cache_write_tokens=$10, cost_usd=$11, turn_only=$12,
            tools_used = case when $5 then $6::jsonb else tools_used end
      where id = $1`,
    [
      id,
      done.ok,
      done.tokens,
      done.ms,
      told,
      used,
      done.inputTokens ?? null,
      done.outputTokens ?? null,
      done.cacheReadTokens ?? null,
      done.cacheWriteTokens ?? null,
      typeof done.costUsd === 'number' && Number.isFinite(done.costUsd) && done.costUsd >= 0
        ? done.costUsd
        : null,
      done.turnOnly ?? null
    ]
  );
}

/**
 * Finishes every row that has no ending yet as not answered. The server runs it once as it
 * starts: no request outlives the server, so a row still open then was cut by the app quitting,
 * or its finish write failed, and will never get an answer. It sets only `ok`, as nothing else
 * about how the request ended is known. Under `vite dev` the server hooks run again on a code
 * change without a restart, so a request in flight then reads "No answer" until its own finish
 * write lands. That happens in development only.
 */
export async function finishOpenEgress(db: Db): Promise<void> {
  await db.query(`update egress set ok = false where ok is null`);
}

/**
 * The ledger, newest first, paged after `before`, the last id a page showed. The cursor is an id,
 * not a time, since rows can share an `at` (ties go by `seq`, last first). An unknown id gives none.
 */
export async function egress(
  db: Db,
  q: { before?: string; limit: number }
): Promise<EgressEntry[]> {
  const r = await db.query<Row>(
    `select * from egress where ${KEPT}
        and ($2::text is null or (at, seq) < (select at, seq from egress where id = $2))
      order by at desc, seq desc limit $3`,
    [EGRESS_KEEP_DAYS, q.before ?? null, q.limit]
  );
  return r.rows.map(row);
}

/** Each AI's calls, bytes, tokens and withheld lines since a time, most calls first. */
export async function egressSummary(db: Db, since: string): Promise<EgressTotal[]> {
  const r = await db.query<EgressTotal>(
    `select to_ai as "to", count(*)::int as calls, coalesce(sum(bytes), 0)::int as bytes,
            coalesce(sum(tokens), 0)::int as tokens,
            coalesce(sum(held.n), 0)::int as withheld
       from egress
       cross join lateral (select sum((w ->> 'count')::int) as n
                             from jsonb_array_elements(withheld) as w) as held
      where ${KEPT} and at >= $2
      group by to_ai order by calls desc, to_ai`,
    [EGRESS_KEEP_DAYS, since]
  );
  return r.rows;
}
