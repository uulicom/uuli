// The sweeps that reach the truth layer's tables: the one-time code check and a never-store rule
// saved later (docs/decisions/2026-12-07_one-truth-layer.md). Each reads a table only to delete
// what it names; nothing here is said on a screen or in a prompt.
import { looksLikeOneTimeCode } from '@uuli/funnel';
import { memory } from '@uuli/memory';

/** The list items whose title or detail holds a one-time code, deleted. Gives how many went. */
export async function codesOffTheList(): Promise<number> {
  const db = (await memory()).db;
  const ids = (
    await db.query<{ id: string; title: string; detail: string | null }>(
      `select id, title, detail from keepers`
    )
  ).rows
    .filter((k) => looksLikeOneTimeCode(`${k.title}\n${k.detail ?? ''}`))
    .map((k) => k.id);
  if (ids.length) await db.query(`delete from keepers where id = any($1)`, [ids]);
  return ids.length;
}

/**
 * Claims whose words hold a one-time code, and built text that does, deleted. Calendar titles are
 * not where codes arrive, as at the door. Gives how many went.
 */
export async function codesOffClaims(): Promise<number> {
  const mem = await memory();
  const claims = (await mem.claimWords())
    .filter((c) => looksLikeOneTimeCode(`${c.text}\n${c.words ?? ''}`))
    .map((c) => c.id);
  const built = (await mem.renderings())
    .filter((r) => r.parts.some((p) => looksLikeOneTimeCode(p.text)))
    .map((r) => r.key);
  return (await mem.deleteClaims(claims)) + (await mem.deleteRenderings(built));
}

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
