// The person's picks: what a bucket uses, and who sees each calendar. A bucket's, as they say it
// in a chat ("put it on my Acme calendar", "use the PO box for the brand"): their AI calls
// `set_bucket_use` with the bucket's id and what it uses, the consent gate checks their own words,
// and Uuli keeps it as their choice for that bucket, with a card and Undo under their line. Every
// later request in that part of their life uses it without asking (auto-ontology: a person's edit
// outlives every rebuild). Nothing here reads their words.
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { BecauseSaid } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { GROUPS, type RuleGroup } from '../gate/audience.ts';
import { chatConsent, typedOf, whyWaiting, type ReadLine } from '../live/consent.ts';
import { choices, choose, lifeBuckets, type Use } from './store.ts';

/** What a bucket may use, as `set_bucket_use` sets it. */
const USES: readonly Use[] = ['calendar', 'account', 'address', 'money'];

/** The tool's arguments: the bucket by its id, and each thing the person settled. */
export interface BucketUseCall extends BecauseSaid {
  bucket: string;
  calendar?: string;
  account?: string;
  address?: string;
  money?: string;
}

/** What a pick changed, as the user's line keeps it for Undo: each use as it stood before ('' none). */
export interface BucketWas {
  id: string;
  was: Partial<Record<Use, string>>;
}

/** Where a bucket pick's card goes: the user's line this turn, and what they typed. */
export interface PickTurn {
  lines: readonly ReadLine[];
  line: string | null;
  typed: () => string;
}

/**
 * One `set_bucket_use` call: the bucket by its exact id, the gate on the user's own words, then the
 * choice kept and its card put under their line with Undo. Money must be an ISO code. What the AI
 * is told, and whether anything was kept.
 */
export async function setBucketUse(
  t: PickTurn,
  a: BucketUseCall,
  now = new Date()
): Promise<{ said: string; kept: boolean }> {
  const b = (await lifeBuckets()).find((x) => x.id === a.bucket && x.status !== 'dropped');
  if (!b)
    return { said: 'No bucket has that id: use the id at the start of its line.', kept: false };
  const money = a.money?.trim();
  if (money && !/^[A-Za-z]{3}$/.test(money))
    return { said: 'money must be a three-letter ISO code, such as "EUR".', kept: false };
  const change: Partial<Record<Use, string>> = {};
  for (const k of USES) {
    const v = k === 'money' ? money?.toUpperCase() : a[k]?.trim();
    if (v) change[k] = v;
  }
  if (!Object.keys(change).length)
    return { said: 'Nothing to keep: give what the bucket uses.', kept: false };
  const v = chatConsent(t, typedOf(t.typed()), {
    kind: 'bucket',
    tool: 'set_bucket_use',
    undoable: true,
    ...(a.because !== undefined ? { because: a.because } : {}),
    ...(a.said ? { said: a.said } : {})
  });
  if (v.act !== 'act') return { said: `Not kept. ${whyWaiting(v)}`, kept: false };
  const before = (await choices())[b.id] ?? {};
  const was: BucketWas['was'] = {};
  for (const k of Object.keys(change) as Use[]) was[k] = before[k] ?? '';
  await choose(b.id, change, now);
  const said = `${b.name} uses ${Object.entries(change)
    .map(([k, x]) => `${k}: ${x}`)
    .join(', ')}`;
  if (t.line)
    await (
      await memory()
    ).db.query(
      `update chat_messages set noted = coalesce(noted, '[]'::jsonb) || $2::jsonb
       where id = $1 and role = 'you'`,
      [
        t.line,
        JSON.stringify([
          {
            id: `bucket:${randomUUID()}`,
            text: said,
            fresh: false,
            cares: [],
            tool: 'set_bucket_use',
            where: 'Your buckets',
            bucket: { id: b.id, was } satisfies BucketWas,
            ...(v.because ? { because: v.because } : {})
          }
        ])
      ]
    );
  return {
    said: `Kept: ${said}. Uuli shows it under their message with Undo; never say yourself that it was kept.`,
    kept: true
  };
}

/** Undo of a pick: each use it set goes back to what the person had chosen before. */
export const undoBucketUse = (b: BucketWas): Promise<void> => choose(b.id, b.was);

/** Registers `set_bucket_use` on a chat turn's server. */
export function registerBucketUse(server: McpServer, t: PickTurn & { now: Date }): void {
  server.registerTool(
    'set_bucket_use',
    {
      title: 'Keep what one of their buckets uses',
      description:
        'When the user tells you which calendar, email account, address or money one of their buckets uses, or confirms the one you picked. bucket: the id at the start of its line under "Their buckets". Give only what they settled. Uuli keeps it for every later request in that part of their life.',
      inputSchema: {
        bucket: z.string().describe("The bucket's id"),
        calendar: z.string().optional().describe("A calendar's name"),
        account: z.string().optional().describe('An email address'),
        address: z.string().optional().describe('A postal address'),
        money: z.string().optional().describe('An ISO currency code, such as "EUR"'),
        because: z
          .string()
          .describe('Their own words it rests on, copied exactly from their message this turn'),
        said: z
          .enum(['to_uuli', 'in_a_draft'])
          .optional()
          .describe('"in_a_draft" only when the words are part of a draft to someone')
      }
    },
    async (a) => {
      const r = await setBucketUse(t, a as BucketUseCall, t.now);
      return {
        content: [{ type: 'text' as const, text: r.said }],
        ...(r.kept ? {} : { isError: true })
      };
    }
  );
}

// ---------------------------------------------------------------------------------------------
// Who sees each calendar, as the person said it: only them, or one or more groups, set in Settings.
// The chat's AI is told it with the calendar tools and applies the rules to an event there. Never
// read from Calendar's own sharing (docs/decisions/2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md).

const SEEN = 'calendar-seen';

/** One calendar's readers: `groups` empty means only the person. */
export interface CalendarSeen {
  /** The calendar's title, as the store names it. */
  title: string;
  groups: RuleGroup[];
  at: string;
}

/** A calendar's key: its whole title, case folded, as the calendar store finds one by name. */
const seenKey = (title: string) => title.trim().toLowerCase();

/** Every calendar the person said who sees, by key. */
export async function calendarsSeen(): Promise<Record<string, CalendarSeen>> {
  return (await (await memory()).getSetting<Record<string, CalendarSeen>>(SEEN)) ?? {};
}

/** Who sees a calendar, as the person said: null when they never said. */
export async function seenBy(title: string): Promise<RuleGroup[] | null> {
  if (!title.trim()) return null;
  return (await calendarsSeen())[seenKey(title)]?.groups ?? null;
}

/**
 * Keeps who sees a calendar: groups (empty for only the person), or null to forget it. Only the
 * four groups a rule can name are kept.
 */
export async function setSeen(
  title: string,
  groups: readonly string[] | null,
  now = new Date()
): Promise<boolean> {
  if (!title.trim()) return false;
  const mem = await memory();
  const all = (await mem.getSetting<Record<string, CalendarSeen>>(SEEN)) ?? {};
  if (groups === null) delete all[seenKey(title)];
  else
    all[seenKey(title)] = {
      title: title.trim(),
      groups: GROUPS.filter((g) => groups.includes(g)),
      at: now.toISOString()
    };
  await mem.setSetting(SEEN, all);
  return true;
}
