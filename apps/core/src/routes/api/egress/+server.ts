import { json } from '@sveltejs/kit';
import { EGRESS_KEEP_DAYS, memory } from '@uuli/memory';
import { EGRESS_PAGE, type EgressAnswer } from '#lib/api.ts';
import { purposeLabel, toLabel } from '#lib/server/ai/purposes.ts';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What left this Mac: the last seven days in totals, and the ledger newest first, a page at a
 * time. ?before=<row id> gives the page after that row. An id that names no row gives none.
 */
export async function GET({ url }) {
  const before = url.searchParams.get('before') ?? undefined;
  const mem = await memory();
  const [week, rows] = await Promise.all([
    mem.egressSummary(new Date(Date.now() - WEEK_MS).toISOString()),
    mem.egress({ before, limit: EGRESS_PAGE })
  ]);
  const answer: EgressAnswer = {
    keepDays: EGRESS_KEEP_DAYS,
    week,
    rows: rows.map((r) => ({
      ...r,
      label: purposeLabel(r.purpose),
      toLabel: toLabel(r.to, r.profile)
    }))
  };
  return json(answer);
}
