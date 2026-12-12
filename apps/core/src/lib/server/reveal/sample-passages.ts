import type { Db, PassageRow } from '@uuli/memory';

import type { RevealDiagnostics } from './diagnostics.ts';

export type SampledPassage = PassageRow & { sample_key: string };

type Selection =
  | { items: string[]; source?: string }
  | { mail: true }
  | { own: 'message' | 'prompt' }
  | { conversations: string[]; theirs?: boolean };

/** Spread the available places across active weeks before taking a second line from a week. */
export async function samplePassages(
  db: Db,
  selection: Selection,
  limit: number,
  tz: string,
  diagnostics?: RevealDiagnostics,
  purpose:
    | 'pack-source'
    | 'pack-person'
    | 'pack-group'
    | 'summary-topic'
    | 'summary-own'
    | 'summary-prompt'
    | 'summary-person' = 'summary-topic'
) {
  let filter: string;
  let args: unknown[];
  if ('items' in selection) {
    filter = 'item = any($3::text[])';
    args = [selection.items];
    if (selection.source) {
      filter += ' and source = $4';
      args.push(selection.source);
    }
  } else if ('mail' in selection) {
    filter = "source = 'mail' and kind = 'message' and at >= now() - interval '90 days'";
    args = [];
  } else if ('own' in selection) {
    filter = 'kind = $3 and from_me is true';
    args = [selection.own];
  } else {
    filter = `source = 'messages' and kind = 'message' and conversation = any($3::text[]) and at >= now() - interval '90 days'
      and (not $4::boolean or not coalesce(from_me, false))`;
    args = [selection.conversations, !!selection.theirs];
  }
  // Rank before limiting. A document gets one place, as does a conversation in a local week.
  // Keep the key for selections that can see the same exchange from different angles.
  const totals = diagnostics ? ', eligible_rows, distinct_examples' : '';
  const rows = (
    await db.query<SampledPassage & { eligible_rows?: number; distinct_examples?: number }>(
      `with candidates as (
       select id, at, ${diagnostics ? 'count(*) over () as eligible_rows,' : ''} date_trunc('week', at at time zone $2) as monday,
         case when kind = 'message' and conversation is not null then
           jsonb_build_array('chat', app, conversation, date_trunc('week', at at time zone $2))::text
         else jsonb_build_array('item', item)::text end as sample_key
       from passages where ${filter}
     ), examples as (
       select distinct on (sample_key) * from candidates
       order by sample_key, at desc nulls last, id
     ), weeks as (
       select *, ${diagnostics ? 'count(*) over () as distinct_examples,' : ''} dense_rank() over (order by monday nulls first) as week from examples
     ), bands as (
       select *, ((week - 1) * $1::int / max(week) over ()) as band from weeks
     ), ranked as (
       select *, row_number() over (partition by band order by at desc nulls last, id) as turn from bands
     ), picked as (
       select id, sample_key${totals} from ranked order by turn, at desc nulls last, id limit $1
     )
     select picked.sample_key${totals}, p.id, p.source, p.kind, p.item, p.title, p.text, p.at, p.from_me, p.who, p.conversation, p.app, p.url
     from picked join passages p using (id) order by p.at desc nulls last, p.id`,
      [limit, tz, ...args]
    )
  ).rows;
  if (diagnostics) {
    const now = Date.now();
    const ages = rows.flatMap((r) => (r.at ? [(now - new Date(r.at).getTime()) / 86400000] : []));
    diagnostics.record({
      step: 'sample',
      purpose,
      eligibleRows: Number(rows[0]?.eligible_rows ?? 0),
      distinctExamples: Number(rows[0]?.distinct_examples ?? 0),
      picked: rows.length,
      dated: ages.length,
      within7Days: ages.filter((d) => d >= 0 && d < 7).length,
      within30Days: ages.filter((d) => d >= 0 && d < 30).length
    });
  }
  return rows;
}
