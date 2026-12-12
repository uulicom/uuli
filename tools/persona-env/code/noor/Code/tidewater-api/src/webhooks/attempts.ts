// Store every webhook attempt, so the dashboard can show each delivery's
// retries: when, what the receiver answered, and how long it took.

import type { Db } from '../db.ts';
import { deliveryEvents, type WebhookJob } from './deliver.ts';

export interface Attempt {
  jobId: string;
  attempt: number;
  status: number | null;
  durationMs: number;
  error: string | null;
  createdAt: Date;
}

/** Start writing one row per attempt. Call once, when the worker starts. */
export function recordAttempts(db: Db): void {
  deliveryEvents.on('attempt', (e: { job: WebhookJob; attempt: number; status: number; ms: number }) => {
    void save(db, e.job, e.attempt, e.status, e.ms, null);
  });
  deliveryEvents.on('given-up', ({ job, error }: { job: WebhookJob; error: unknown }) => {
    void save(db, job, 0, null, 0, error instanceof Error ? error.message : String(error));
  });
}

async function save(db: Db, job: WebhookJob, attempt: number, status: number | null, ms: number, error: string | null) {
  const sql = `INSERT INTO webhook_attempts (job_id, subscription_id, attempt, status, duration_ms, error)
    VALUES ($1, $2, $3, $4, $5, $6)`;
  await db.query(sql, [job.id, job.subscriptionId, attempt, status, ms, error])
    .catch((e: unknown) => console.error('could not store a webhook attempt', e));
}

/** A subscription's latest attempts, newest first, for the dashboard. */
export async function recentAttempts(db: Db, subscriptionId: string, limit = 50): Promise<Attempt[]> {
  const { rows } = await db.query<Attempt>(
    `SELECT job_id AS "jobId", attempt, status, duration_ms AS "durationMs", error, created_at AS "createdAt"
     FROM webhook_attempts WHERE subscription_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [subscriptionId, limit],
  );
  return rows;
}

/** Retries in the last day for each of an account's subscriptions. */
export async function retriesToday(db: Db, accountId: string): Promise<{ subscriptionId: string; retries: number }[]> {
  const { rows } = await db.query<{ subscriptionId: string; retries: number }>(
    `SELECT a.subscription_id AS "subscriptionId", count(*) FILTER (WHERE a.attempt > 1)::int AS retries
     FROM webhook_attempts a JOIN webhook_subscriptions s ON s.id = a.subscription_id
     WHERE s.account_id = $1 AND a.created_at > now() - interval '1 day' GROUP BY 1`,
    [accountId],
  );
  return rows;
}
