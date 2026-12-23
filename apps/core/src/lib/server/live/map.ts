// The map of what Uuli keeps, for a chat whose AI looks things up (the lean turn): each source with
// how many it holds, from when to when, and the tool that reads it; their earlier chats with Uuli;
// what is off in Settings; and what the user keeps from their AI, by category name only. Built from counts and dates, never from
// a word of what is kept, so it says what there is to look up and nothing of what it says.
// docs/decisions/2026-12-09_a-chat-gets-the-question-a-map-and-the-tools.md
import { here } from '../words.ts';
import { sourceSettings } from '#lib/capabilities.ts';
import type { AccessChoice, SensitiveCategory } from '@uuli/contract';
import { memory, type Memory } from '@uuli/memory';
import { heldName } from '#lib/held.ts';
import type { Part } from '../gate/types.ts';
import type { TurnTools } from './turn.ts';

/** The heading the map goes under. */
export const MAP_HEADING = `What Uuli keeps on this ${here.computer} (counts and dates only: look inside with the tools)`;

/** A kind of passage as the map names it, by its source and kind. */
const KIND_NAMES: Record<string, string> = {
  'messages/message': 'Messages',
  'messages/alert': 'Chat alerts',
  'mail/message': 'Mails',
  'mail/attachment': 'Mail attachments',
  'browser/page': 'Pages they read',
  'browser/search': 'Searches',
  'files/doc': 'Documents',
  'git/commit': 'Commits',
  'agents/prompt': 'What they typed to their AI apps',
  'calendar/event': 'Calendar events'
};

/**
 * The tool that reads each source, when the turn has it; `search_memory` finds every kept text,
 * and is named where it is the way in.
 */
function toolOf(source: string, reach: TurnTools): string {
  if (source === 'messages' && reach.messages) return 'search_messages';
  if (source === 'mail' && reach.mail) return 'search_mail';
  if (source === 'calendar' && reach.calendar) return 'read_calendar';
  if (source === 'git' && reach.files) return 'repo_history';
  if (source === 'files' && reach.files) return 'search_memory, read_file';
  if (source === 'browser' && reach.history) return 'search_memory, search_history';
  return 'search_memory';
}

/** A count and a span of days, as the map says them: "43, 2026-10-10 to 2026-11-19". */
function span(n: number, from: string | null, to: string | null): string {
  const days = from && to ? (from === to ? `, ${from}` : `, ${from} to ${to}`) : '';
  return `${n.toLocaleString('en')}${days}`;
}

interface Counted {
  source: string;
  kind: string;
  n: number;
  a: string | null;
  b: string | null;
}

/** The passages Uuli keeps, by source and kind, with their first and last day. */
async function passageCounts(mem: Memory): Promise<Counted[]> {
  const r = await mem.db.query<Counted>(
    `select source, kind, count(*)::int as n, min(at)::date::text as a, max(at)::date::text as b
     from passages group by source, kind order by count(*) desc`
  );
  return r.rows;
}

/** One count, or null when it cannot be read: the map then leaves that line out. */
async function one<T>(mem: Memory, sql: string): Promise<T | null> {
  return (await mem.db.query<T>(sql).catch(() => ({ rows: [] as T[] }))).rows[0] ?? null;
}

/** The switches that are off, by what they read. Only the reads a chat could ask about. */
function offLines(access: AccessChoice | null): string[] {
  const deep = access?.deep;
  return [
    !deep?.messages && 'messages',
    !deep?.mail && 'mail',
    !deep?.calendar && 'calendar',
    !deep?.documents && 'document text',
    !deep?.searches && 'pages and searches',
    !deep?.aiPrompts && 'what they type to their AI apps'
  ].filter((x): x is string => !!x);
}

/**
 * The map, as one block of lines: each kept source with its count, days and tool; their list, the
 * days noted, app time and their earlier chats; what is off in Settings; and the categories kept
 * from their AI.
 */
export async function storedMap(o: {
  access: AccessChoice | null;
  reach: TurnTools;
  /** The chat being answered: not counted among the earlier chats. */
  chat?: string | null;
}): Promise<Part> {
  const mem = await memory();
  const kept = (await passageCounts(mem).catch(() => [] as Counted[])).map((c) => {
    const name = KIND_NAMES[`${c.source}/${c.kind}`] ?? `${c.kind} (${c.source})`;
    return `${name}: ${span(c.n, c.a, c.b)} (${toolOf(c.source, o.reach)})`;
  });
  const list = await one<{ n: number }>(
    mem,
    `select count(*)::int as n from keepers where status in ('open', 'maybe-changed')`
  );
  const days = await one<{ n: number; a: string | null; b: string | null }>(
    mem,
    `select count(distinct at::date)::int as n,
       min(at)::date::text as a, max(at)::date::text as b from moments`
  );
  const apps = await one<{ a: string | null; b: string | null }>(
    mem,
    `select min(start_at)::date::text as a, max(end_at)::date::text as b from app_history`
  );
  // Earlier chats with Uuli, found and read whole with their own tools (`chats.ts`).
  const chats = (
    await mem.db
      .query<{ n: number; a: string | null; b: string | null }>(
        `select count(distinct chat_id)::int as n, min(created_at)::date::text as a,
           max(created_at)::date::text as b
         from chat_messages where not failed and ($1::text is null or chat_id <> $1)`,
        [o.chat ?? null]
      )
      .catch(() => ({ rows: [] }))
  ).rows[0];
  const off = offLines(o.access);
  const lines = [
    ...kept,
    ...(list ? [`Their list: ${list.n} open (list_items)`] : []),
    ...(days?.n
      ? [`Their days, noted hour by hour: ${span(days.n, days.a, days.b)} (read_day)`]
      : []),
    ...(apps?.a ? [`App time: ${apps.a} to ${apps.b} (app_time)`] : []),
    ...(chats?.n
      ? [`Earlier chats with Uuli: ${span(chats.n, chats.a, chats.b)} (search_chats, read_chat)`]
      : []),
    ...(o.reach.files
      ? [
          'Their past sessions in Claude Code, Codex and other AI apps, whole (search_ai_sessions, list_ai_sessions, read_ai_session)'
        ]
      : []),
    ...(o.reach.calendar && !kept.some((l) => l.startsWith(KIND_NAMES['calendar/event']))
      ? ['Calendar: on (read_calendar, any dates)']
      : []),
    ...(off.length ? [`Collection off (${sourceSettings}): ${off.join(', ')}`] : [])
  ];
  return { heading: MAP_HEADING, lines };
}
