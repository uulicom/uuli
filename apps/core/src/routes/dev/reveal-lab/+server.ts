import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { addCare } from '#lib/server/cares/store.ts';
import { buildPacks } from '#lib/server/reveal/packs.ts';
import { labAccess, labState, runRevealLab, type LabState } from '#lib/server/lab/reveal-lab.ts';

/** The reveal lab's state: the run going now, else the last one kept. Development only. */
export async function GET({ url }) {
  if (!import.meta.env.DEV) error(404);
  if (url.searchParams.has('access'))
    return json(await labAccess(), { headers: { 'cache-control': 'no-store' } });
  // ?packs=1: only the evidence packs, timed, with no AI asked (for measuring the server).
  if (url.searchParams.has('packs')) {
    const t = performance.now();
    const p = await buildPacks();
    return json({ ms: Math.round(performance.now() - t), parts: p.ms, chars: p.chars });
  }
  return json(labState() ?? (await (await memory()).getSetting<LabState>('reveal-lab')) ?? null, {
    headers: { 'cache-control': 'no-store' }
  });
}

/**
 * Starts a lab run (or returns the one running); it sends evidence to the user's own AI. With
 * `{ focus }`, the user's pick from the reveal's focus becomes a care in their own words.
 */
export async function POST({ request }) {
  if (!import.meta.env.DEV) error(404);
  const body = (await request.json().catch(() => null)) as {
    focus?: unknown;
    once?: unknown;
    expectedProfile?: unknown;
    mode?: unknown;
  } | null;
  if (!body || typeof body !== 'object') error(400);
  if (typeof body.focus === 'string') return json(await addCare(body.focus));
  if (body.mode !== 'preview' && body.mode !== 'study' && body.mode !== 'classic') error(400);
  if (body.expectedProfile !== undefined && typeof body.expectedProfile !== 'string') error(400);
  if (body.once !== undefined) {
    if (body.mode !== 'study' || (body.once !== 'codex' && body.once !== 'claude')) error(400);
    if (
      request.headers.get('origin') !== new URL(request.url).origin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      error(403);
  }
  return json(await runRevealLab(body.mode, body.once, body.expectedProfile), {
    headers: { 'cache-control': 'no-store' }
  });
}
