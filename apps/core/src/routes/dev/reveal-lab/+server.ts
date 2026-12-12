import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { addCare } from '#lib/server/cares/store.ts';
import { buildPacks } from '#lib/server/reveal/packs.ts';
import { labState, runRevealLab, type LabState } from '#lib/server/lab/reveal-lab.ts';

/** The reveal lab's state: the run going now, else the last one kept. Development only. */
export async function GET({ url }) {
  if (!import.meta.env.DEV) error(404);
  // ?packs=1: only the evidence packs, timed, with no AI asked (for measuring the server).
  if (url.searchParams.has('packs')) {
    const t = performance.now();
    const p = await buildPacks();
    return json({ ms: Math.round(performance.now() - t), parts: p.ms, chars: p.chars });
  }
  return json(labState() ?? (await (await memory()).getSetting<LabState>('reveal-lab')) ?? null);
}

/**
 * Starts a lab run (or returns the one running); it sends evidence to the user's own AI. With
 * `{ focus }`, the user's pick from the reveal's focus becomes a care in their own words.
 */
export async function POST({ request }) {
  if (!import.meta.env.DEV) error(404);
  const body = (await request.json().catch(() => ({}))) as { focus?: unknown };
  if (typeof body.focus === 'string') return json(await addCare(body.focus));
  return json(await runRevealLab());
}
