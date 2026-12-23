// A chat's typed reads of time: `read_day` (a day gone by, or up to a week, as Uuli noted it) and
// `app_time` (time in apps over a stretch). The AI gives the days as ISO dates, worked out from the
// today it is always given; Uuli reads no word of the question to choose them. Code checks only
// that each is a real date in reach. Each answer goes through the tool's gate and the ledger like
// every read (`answer` in `server.ts`), and its lines carry the `day` and `apps` cites recall's do.
// docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md
import { here } from '../words.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import { appTimeFor, typicalDay } from '../apptime/context.ts';
import { periodBetween, type Period } from '../apptime/period.ts';
import type { Gate } from '../gate/index.ts';
import { dayBudget } from '../recall/budget.ts';
import { pastDaysBetween, pastLines } from '../recall/past.ts';
import { asCite } from '../recall/prompt.ts';
import { said, type LiveLine, type LiveRead } from './lines.ts';

/** The two tools, by the names the AI calls them. */
export const DAY_TOOLS = ['read_day', 'app_time'] as const;
export type DayTool = (typeof DAY_TOOLS)[number];

/**
 * `read_day`'s arguments: ISO days, the part of one day by its hours, and what to look for among
 * what Uuli keeps word for word from days it did not note, in the AI's own words.
 */
export interface ReadDayArgs {
  from: string;
  to?: string;
  from_hour?: number;
  to_hour?: number;
  about?: string;
}

/** `app_time`'s arguments: ISO days and typed choices, never words. */
export interface AppTimeArgs {
  from?: string;
  to?: string;
  weekdays?: number[];
  by_month?: boolean;
  everything?: boolean;
  app?: string;
}

/** A day line recall made, as a tool's line: the same words and cite. */
const asLive = (l: {
  text: string;
  cite: string;
  whole?: string;
  at?: string;
  label?: string;
  theirs?: LiveLine['theirs'];
  passage?: LiveLine['passage'];
}): LiveLine => ({
  text: l.text,
  cite: asCite(l.cite),
  ...(l.whole ? { whole: l.whole } : {}),
  ...(l.at ? { at: l.at } : {}),
  ...(l.label ? { label: l.label } : {}),
  ...(l.theirs?.length ? { theirs: l.theirs } : {}),
  ...(l.passage ? { passage: l.passage } : {})
});

/**
 * The days `args` name, as recall sends a day: hour by hour, with its app time and calendar, or
 * why Uuli has no hours for it and what it keeps word for word from it. Days it cannot read, or a
 * day ahead, are said back to the AI in Uuli's own words.
 */
export async function readDays(args: ReadDayArgs, gate: Gate, now: Date): Promise<LiveRead> {
  const part = args.from_hour !== undefined || args.to_hour !== undefined;
  const past = pastDaysBetween(
    {
      from: args.from,
      ...(args.to !== undefined ? { to: args.to } : {}),
      ...(part ? { hours: [args.from_hour ?? 0, args.to_hour ?? 24] as [number, number] } : {})
    },
    now
  );
  if (typeof past === 'string') return said(past);
  const about = args.about?.trim();
  const near = about ? await embedOne(about, { query: true }).catch(() => null) : null;
  const lines = await pastLines(await memory(), past, {
    gate,
    now,
    withText: true,
    theirs: gate.passages,
    order: false,
    budget: dayBudget('chat'),
    near
  });
  return {
    heading: 'Their day, as Uuli noted it, read just now',
    lines: lines.map(asLive),
    notes: []
  };
}

/**
 * The period `args` name, or Uuli's words for why they name none: no days give a typical day over
 * the 14 days before today, with any weekdays given. The MCP server's `app_time` reads the same.
 */
export function appTimePeriod(args: Omit<AppTimeArgs, 'app'>, now: Date): Period | string {
  if (args.from === undefined && args.to === undefined && !args.everything)
    return { ...typicalDay(now), ...(args.weekdays ? { weekdays: args.weekdays } : {}) };
  return periodBetween(
    {
      ...(args.from !== undefined ? { from: args.from } : {}),
      ...(args.to !== undefined ? { to: args.to } : {}),
      ...(args.weekdays ? { weekdays: args.weekdays } : {}),
      ...(args.by_month ? { byMonth: true } : {}),
      ...(args.everything ? { everything: true } : {})
    },
    now
  );
}

/**
 * App time for the stretch `args` name, as recall sends it (`appTimePeriod`). App names pass the
 * gate; `app` keeps one app by its whole name.
 */
export async function readAppTime(args: AppTimeArgs, gate: Gate, now: Date): Promise<LiveRead> {
  const period = appTimePeriod(args, now);
  if (typeof period === 'string') return said(period);
  const text = await appTimeFor(period, gate, now, {
    order: true,
    ...(args.app ? { app: args.app } : {})
  });
  const lines = text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => ({ text: l.replace(/^- /, '').trim(), cite: asCite('apps') }));
  return { heading: 'Their app time, read just now', lines, notes: [] };
}

/** One read through the tool's gate and the ledger, as every chat tool answers (`server.ts`). */
export type DayAnswer = (
  tool: DayTool,
  read: (gate: Gate) => Promise<LiveRead>
) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>;

const DAY = z.string().describe('A day, such as "2026-12-08"');

/**
 * Registers `read_day` and `app_time` on a chat turn's server, in every chat, as the list tools
 * are. `answer` sends each read through the tool's gate and the ledger.
 */
export function registerDayTools(server: McpServer, now: Date, answer: DayAnswer): void {
  server.registerTool(
    'read_day' satisfies DayTool,
    {
      title: 'Read a day gone by',
      description: `What the user did on a day gone by or today, or on up to 7 days, as Uuli noted it on their ${here.computer}: the day hour by hour (windows, pages, files, messages, calls), its app time and calendar; for a day Uuli did not note, why, and what it keeps from that day word for word. Work the days out from today's date. to is the last day, from when left out. from_hour and to_hour narrow one day to a part of it (12 and 17 for the afternoon). Never a day ahead: read_calendar has those. Text other people wrote comes inside their_words blocks.`,
      inputSchema: {
        from: DAY,
        to: DAY.optional(),
        from_hour: z.number().int().min(0).max(23).optional(),
        to_hour: z.number().int().min(1).max(24).optional(),
        about: z
          .string()
          .optional()
          .describe('What they are looking for, so the nearest of what Uuli keeps comes first')
      }
    },
    (a) => answer('read_day', (gate) => readDays(a, gate, now))
  );
  server.registerTool(
    'app_time' satisfies DayTool,
    {
      title: 'Time in apps',
      description: `Which apps were in front on the user's ${here.computer} over a stretch of days: time per app and per kind, switches, the moves made most, time away and, for one day, the order. to is the last day, from when left out. weekdays keeps only those days (0 is Sunday, 6 Saturday), as for "on Mondays"; by_month says it month by month; everything is all Uuli has; app keeps one app by its name. With no days, a typical day over the 14 days before today.`,
      inputSchema: {
        from: DAY.optional(),
        to: DAY.optional(),
        weekdays: z.array(z.number().int().min(0).max(6)).optional(),
        by_month: z.boolean().optional(),
        everything: z.boolean().optional(),
        app: z.string().optional().describe('One app, by the name Uuli shows, such as "Slack"')
      }
    },
    (a) => answer('app_time', (gate) => readAppTime(a, gate, now))
  );
}
