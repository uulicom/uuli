import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';

/** Development only: nodes whose label, text or tokens match a pattern, for cleaning one's own memory. */
export async function GET({ url }) {
  if (!import.meta.env.DEV) error(404);
  const q = `%${url.searchParams.get('q') ?? ''}%`;
  const mem = await memory();
  const r = await mem.db.query<{
    id: string;
    type: string;
    kind: string;
    source: string;
    label: string;
  }>(
    `select id, type, kind, source, label from nodes
     where label ilike $1 or text ilike $1 or array_to_string(tokens, ' ') ilike $1
     order by type, weight desc limit 200`,
    [q]
  );
  return json({ count: r.rows.length, rows: r.rows });
}
