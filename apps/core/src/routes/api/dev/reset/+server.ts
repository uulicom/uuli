import { error, json } from '@sveltejs/kit';
import { resetForTrial } from '#lib/server/purge.ts';

/**
 * Development only: forget everything Uuli gathered, so the first-run
 * experience can be tried again. Keeps guardrails, access choices and the MCP
 * token. A built app (the Mac app) answers 404.
 */
export async function POST() {
  if (!import.meta.env.DEV) error(404);
  return json({ ok: true, removed: await resetForTrial() });
}
