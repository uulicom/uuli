import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { copyBefore, holdUndo } from '#lib/server/undo.ts';

/**
 * Discard what Uuli noted: some moments ({ ids }), or a stretch of the day ({ from, to }).
 * Keepers that only came from discarded messages go with them. Answers `undo`, the handle
 * `/api/undo` takes back, which brings them all back; null when nothing was there.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { ids?: unknown; from?: string; to?: string };
  const db = (await memory()).db;
  let ids: string[] = [];
  if (Array.isArray(body.ids)) ids = body.ids.filter((x): x is string => typeof x === 'string');
  else if (body.from && body.to) {
    const r = await db.query<{ id: string }>(`select id from moments where at >= $1 and at < $2`, [
      body.from,
      body.to
    ]);
    ids = r.rows.map((x) => x.id);
  }
  if (!ids.length) return json({ ok: true, removed: 0, undo: null });
  const onlyFrom = `kind <> 'remember' and evidence <@ $1::jsonb`;
  const copy = await copyBefore(db, [
    { table: 'moments', where: 'id = any($1)', params: [ids] },
    { table: 'keepers', where: onlyFrom, params: [JSON.stringify(ids)] }
  ]);
  await db.query(`delete from moments where id = any($1)`, [ids]);
  await db.query(`delete from keepers where ${onlyFrom}`, [JSON.stringify(ids)]);
  return json({ ok: true, removed: ids.length, undo: await holdUndo(db, copy) });
}
