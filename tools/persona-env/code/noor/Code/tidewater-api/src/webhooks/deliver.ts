// Deliver queued webhooks. A job is one event for one subscription.
// A failed POST is retried with ferrule's backoff, off the request path.

import { EventEmitter } from 'node:events';
import { retry } from 'ferrule';
import { signatureHeader } from './sign.ts';

export interface WebhookJob {
  id: string;
  subscriptionId: string;
  url: string;
  secret: string;
  payload: string;
}

/** The receiver answered, but not with a 2xx. */
export class DeliveryError extends Error {
  status: number;
  constructor(status: number) {
    super(`webhook receiver answered ${status}`);
    this.status = status;
  }
}

export const MAX_ATTEMPTS = 6;
export const deliveryEvents = new EventEmitter(); // 'attempt' after each answer, 'given-up' at the end

export async function deliverWebhook(job: WebhookJob): Promise<void> {
  const post = async (attempt: number) => {
    const started = Date.now();
    const headers = { 'content-type': 'application/json', 'tidewater-signature': signatureHeader(job.payload, job.secret) };
    const res = await fetch(job.url, { method: 'POST', headers, body: job.payload, signal: AbortSignal.timeout(10_000) });
    deliveryEvents.emit('attempt', { job, attempt, status: res.status, ms: Date.now() - started });
    if (!res.ok) throw new DeliveryError(res.status);
  };
  const options = { maxAttempts: MAX_ATTEMPTS, baseMs: 2_000, maxDelayMs: 300_000 };
  await retry(post, options).catch((error: unknown) => {
    deliveryEvents.emit('given-up', { job, error });
    throw error;
  });
}

// A 410 Gone means the receiver removed this endpoint for good. Retrying
// only fills their logs, so stop at once and close the subscription.
import { use } from 'ferrule';
import type { Db } from '../db.ts';

const isGone = (error: unknown) => error instanceof DeliveryError && error.status === 410;
use({ giveUp: ({ error }) => isGone(error) });
export async function closeIfGone(db: Db, job: WebhookJob, error: unknown): Promise<void> {
  if (!isGone(error)) return;
  await db.query(`UPDATE webhook_subscriptions SET active = false, closed_reason = 'gone' WHERE id = $1`, [job.subscriptionId]);
}

// One log line per POST, with the attempt and the most attempts allowed,
// so the release dashboard can show the retry count.
deliveryEvents.on('attempt', ({ job, attempt, status, ms }) => {
  console.info(`webhook ${job.id}: attempt ${attempt} of ${MAX_ATTEMPTS}, ${status} in ${ms} ms`);
});
