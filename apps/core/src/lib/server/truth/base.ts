// The base record of each subject (a calendar occurrence, a list row, a person) and the claims in
// play on it, read the same way by the readers (`now.ts`) and the writer (`apply.ts`).
import { dueFrom, type Claim, type Day, type SubjectId } from '@uuli/contract';
import type { CalendarAheadRow, Memory, Tx } from '@uuli/memory';
import { IN_PLAY, type Base, type Party } from './settle.ts';
import { subjectKind } from './slots.ts';

/** A calendar occurrence's own values, and who organised it. */
export function eventBase(row: CalendarAheadRow): Base {
  return {
    subject: `event:${row.id}`,
    slots: {
      'event.start': {
        value:
          row.allDay && row.day
            ? { day: row.day }
            : { at: row.at, ...(row.end ? { end: row.end } : {}) },
        by: 'calendar'
      },
      ...(row.location
        ? { 'event.place': { value: { place: row.location }, by: 'calendar' } }
        : {}),
      'event.on': { value: { on: !row.cancelled }, by: 'calendar' }
    },
    // An invite was organised by someone else, whose name the calendar does not give.
    parties: { organiser: row.invited ? 'them' : 'you' }
  };
}

/** A series as its next occurrence has it (its last, when none is ahead). No start of its own. */
export function seriesBase(series: string, rows: CalendarAheadRow[], now: Date): Base {
  const next = rows.find((r) => Date.parse(r.at) >= now.getTime()) ?? rows.at(-1);
  if (!next) return { subject: `series:${series}`, slots: {}, parties: {} };
  const { 'event.start': _start, ...slots } = eventBase(next).slots;
  return { subject: `series:${series}`, slots, parties: eventBase(next).parties };
}

/** A list row as the truth layer reads it. */
export interface KeeperBase {
  id: string;
  kind: string;
  title: string;
  title_by: 'you' | 'them' | 'ai';
  who: string | null;
  person: string | null;
  due: Date | string | null;
  due_day: Day | null;
  status: 'open' | 'done' | 'dismissed' | 'maybe-changed' | 'past';
  committed: boolean;
}

const KEEPER_COLUMNS = `id, kind, title, title_by, who, person, due, due_day, status, committed`;

/** List rows by id, or the open ones (optionally due between `from` and `to`). */
export async function keeperRows(
  db: Tx,
  q: { ids: string[] } | { open: true; from?: Date; to?: Date }
): Promise<KeeperBase[]> {
  if ('ids' in q) {
    const r = await db.query<KeeperBase>(
      `select ${KEEPER_COLUMNS} from keepers where id = any($1) order by id`,
      [q.ids]
    );
    return r.rows;
  }
  // A row a claim may have moved or reopened is read too: `items` keeps what stands in the window.
  const r = await db.query<KeeperBase>(
    `select ${KEEPER_COLUMNS} from keepers
     where (status in ('open', 'maybe-changed')
         and ($1::timestamptz is null or coalesce(due, due_day::timestamptz) >= $1)
         and ($2::timestamptz is null or coalesce(due, due_day::timestamptz) < $2))
       or 'item:' || id in (select subject from claims
         where slot in ('item.due', 'item.status') and status in ('standing', 'contested'))
     order by coalesce(due, due_day::timestamptz) nulls last, id`,
    [q.from?.toISOString() ?? null, q.to?.toISOString() ?? null]
  );
  return r.rows;
}

/** A list row's own values, and who asked or agreed. */
export function itemBase(row: KeeperBase): Base {
  const person: Party = row.person ? `person:${row.person}` : 'them';
  const status = row.status === 'maybe-changed' ? 'open' : row.status;
  const mine = row.committed || row.kind === 'promise';
  return {
    subject: `item:${row.id}`,
    slots: {
      'item.status': { value: { status }, by: 'record' },
      'item.due': { value: { due: dueFrom(row.due, row.due_day) }, by: 'record' },
      ...(mine ? { 'item.owner': { value: { owner: 'you' }, by: 'record' } } : {})
    },
    parties:
      row.kind === 'plan'
        ? { agreed: ['you', person] }
        : row.kind === 'remember'
          ? {}
          : { asker: person }
  };
}

/** The base of each subject: calendar rows, list rows and people read in one go each. */
export async function basesOf(
  mem: Memory,
  subjects: readonly SubjectId[],
  now: Date
): Promise<Map<SubjectId, Base>> {
  const out = new Map<SubjectId, Base>();
  const idsOf = (kind: string) =>
    subjects.filter((s) => subjectKind(s) === kind).map((s) => s.slice(kind.length + 1));
  const events = idsOf('event');
  if (events.length)
    for (const row of await mem.calendarAhead({ ids: events }))
      out.set(`event:${row.id}`, eventBase(row));
  const series = idsOf('series');
  if (series.length) {
    const rows = await mem.calendarAhead({ series });
    for (const s of series)
      out.set(
        `series:${s}`,
        seriesBase(
          s,
          rows.filter((r) => r.series === s),
          now
        )
      );
  }
  const items = idsOf('item');
  if (items.length)
    for (const row of await keeperRows(mem.db, { ids: items }))
      out.set(`item:${row.id}`, itemBase(row));
  for (const id of idsOf('e')) {
    const node = await mem.node(`e:${id}`);
    out.set(`e:${id}`, {
      subject: `e:${id}`,
      slots: node ? { 'person.name': { value: { name: node.label }, by: 'record' } } : {},
      parties: {}
    });
  }
  for (const s of subjects) if (!out.has(s)) out.set(s, { subject: s, slots: {}, parties: {} });
  return out;
}

/**
 * The slot claims in play on these subjects, by subject. A claim the user's prose replaced
 * ("That's wrong" with no new value) is out of play: its supersedes link comes from no slot.
 */
export async function claimsInPlay(
  mem: Memory,
  subjects: readonly SubjectId[]
): Promise<Map<SubjectId, Claim[]>> {
  const out = new Map<SubjectId, Claim[]>(subjects.map((s) => [s, []]));
  if (!subjects.length) return out;
  const found = (await mem.claims({ subjects: [...subjects], statuses: [...IN_PLAY] })).filter(
    (c) => c.slot !== null
  );
  const outOfPlay = await replacedByProse(
    mem,
    found.filter((c) => c.status === 'superseded').map((c) => c.id)
  );
  for (const c of found) if (!outOfPlay.has(c.id)) out.get(c.subject)?.push(c);
  return out;
}

/** Of these claims, those a standing claim with no slot superseded. */
export async function replacedByProse(mem: Memory, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const r = await mem.db.query<{ to_id: string }>(
    `select l.to_id from claim_links l join claims c on c.id = l.from_id
     where l.kind = 'supersedes' and l.to_id = any($1) and c.slot is null and c.status = 'standing'`,
    [ids]
  );
  return new Set(r.rows.map((x) => x.to_id));
}

/** The claims that bear on one calendar occurrence: its own and its series'. */
export function eventClaims(
  id: string,
  series: string | null,
  bySubject: Map<SubjectId, Claim[]>
): Claim[] {
  return [
    ...(bySubject.get(`event:${id}`) ?? []),
    ...(series ? (bySubject.get(`series:${series}`) ?? []) : [])
  ];
}
