import { memory } from '@uuli/memory';

/**
 * The truth layer's rows a rule now names (`named`, the door's judgement of a row as the day's
 * text): claims (their words and Uuli's), calendar occurrences ahead, and built text, dropped whole
 * so it is built again. Gives how many went.
 */
export async function purgeTruth(
  named: (body: Record<string, string | null>, kind: string) => boolean
): Promise<number> {
  const mem = await memory();
  const claims = (await mem.claimWords())
    .filter((c) => named({ text: c.text, words: c.words }, 'claim'))
    .map((c) => c.id);
  const ahead = (
    await mem.db.query<{
      id: string;
      title: string;
      location: string | null;
      calendar: string | null;
    }>(`select id, title, location, calendar from calendar_ahead`)
  ).rows
    .filter(({ title, location, calendar }) =>
      named({ title, location, calendar }, 'calendar-event')
    )
    .map((r) => r.id);
  const built = (await mem.renderings())
    .filter((r) => r.parts.some((p) => named({ text: p.text }, 'rendering')))
    .map((r) => r.key);
  return (
    (await mem.deleteClaims(claims)) +
    (await mem.deleteCalendarAhead(ahead)) +
    (await mem.deleteRenderings(built))
  );
}

/** Deletes these claims, words and all: a line the user removed. */
export async function deleteClaims(ids: string[]): Promise<number> {
  return ids.length ? (await memory()).deleteClaims(ids) : 0;
}

/**
 * Deletes lines the user removed, words and all: every claim under these handles (or whose handle
 * starts with `prefix`), whatever its status, and these claims. Gives the events they rested on
 * (their tellings), for the caller to take out of the log.
 */
export async function deleteToldLines(
  handles: readonly string[],
  ids: readonly string[] = [],
  prefix?: string
): Promise<string[]> {
  const mem = await memory();
  const found = [
    ...(handles.length ? await mem.claims({ handles: [...handles] }) : []),
    ...(ids.length ? await mem.claims({ ids: [...ids] }) : []),
    ...(prefix ? await mem.claims({ handlePrefix: prefix }) : [])
  ];
  if (!found.length) return [];
  await mem.deleteClaims([...new Set(found.map((c) => c.id))]);
  return [...new Set(found.flatMap((c) => c.evidence))];
}

/**
 * The claims an export carries: every line the user said, and every line of Uuli's they replaced,
 * so a correction still holds after a restore. Then the links between them. Restored in order.
 */
export const EXPORTED_TRUTH: { table: string; where: string }[] = [
  { table: 'claims', where: `status <> 'undone' and (source = 'you' or status = 'superseded')` },
  {
    table: 'claim_links',
    where: `from_id in (select id from claims where status <> 'undone' and source = 'you')
      and to_id in (select id from claims where status <> 'undone'
        and (source = 'you' or status = 'superseded'))`
  },
  {
    table: 'open_brain_rows',
    where:
      "claim_id is null or claim_id in (select id from claims where source = 'you' and status <> 'undone')"
  }
];
