import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { learnedThisWeek, stillFollowed, unlearn } from '#lib/server/lessons/index.ts';

/**
 * Learned this week: what Uuli learned from your corrections, newest first, and
 * `older`, the lessons from before this week that Uuli still goes by.
 */
export async function GET() {
  const lessons = await learnedThisWeek();
  return json({ lessons, older: await stillFollowed(lessons) });
}

/**
 * { id, undo: true }: "Not right". The lesson stops and is not learned again for 30 days. Taking
 * back a rested question ("Ask again") makes it askable now.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { id?: unknown; undo?: unknown };
  if (typeof body.id !== 'string' || body.undo !== true) error(400, 'id and undo: true expected');
  const mem = await memory();
  const l = (
    await mem.db.query<{ kind: string; effect: { care?: string } }>(
      `select kind, effect from lessons where id = $1`,
      [body.id]
    )
  ).rows[0];
  const ok = await unlearn(body.id);
  if (ok && l?.kind === 'question' && l.effect.care)
    await mem.db.query(`update cares set skips = 0, ask_after = null where id = $1`, [
      l.effect.care
    ]);
  return json({ ok });
}
