// Messages: who you talk with and when, across Messages, WhatsApp and the chat
// apps whose alerts reach Notification Center (Slack, Teams, Discord, Signal).
// Only with the messages switch on, and Full Disk Access.
// On Windows only the chat app alerts are read: Messages, WhatsApp
// and Contacts keep their own rows in the platform's table, Mac only.
//
// What becomes an item: one per app (counts, hours, how much you write versus
// read) and one per conversation you are most in. Message text becomes topic
// bodies, which the pipeline guards and clusters on the Mac and never stores
// or sends; their labels say only the app, so a topic's examples never carry a
// message.
import type { Missed, RawItem } from '@uuli/contract';
import { available, os } from '@uuli/platform';
import {
  loadContacts,
  readAlerts,
  readDown,
  readIMessage,
  readWhatsApp,
  type Msg,
  type ReadResult
} from '../messages/read.ts';
import { fmt, missedWhy } from '../util/fs.ts';
import { groupBy } from '../util/group.ts';
import { ScanSkipped, type ScanContext, type Scanner, type ScanWindow } from '../types.ts';

const DAYS = 90;
/** Conversations kept as items, most messages first. */
export const TOP_CONVERSATIONS = 25;
/** At least this many of each app's busiest conversations are kept too, so one app never takes every place. */
export const PER_APP_CONVERSATIONS = 5;
/** Message bodies handed to topic finding, newest first. */
const MAX_BODIES = 3000;
const MIN_BODY = 24;

const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
const PARTS = [
  [5, 12, 'mornings'],
  [12, 17, 'afternoons'],
  [17, 22, 'evenings'],
  [22, 29, 'late at night']
] as const;

/** "evenings": the part of the day holding the most of these hours. */
export function partOfDay(hours: number[]): string {
  const counts = PARTS.map(([from, to]) =>
    hours.reduce((n, h) => n + (h >= from && h < to ? 1 : h + 24 >= from && h + 24 < to ? 1 : 0), 0)
  );
  return PARTS[counts.indexOf(Math.max(...counts))][2];
}

function hourFacts(msgs: Msg[]): Record<string, number> {
  const f: Record<string, number> = Object.fromEntries(HOURS.map((h) => [`h${h}`, 0]));
  for (const m of msgs) f[`h${String(new Date(m.at).getHours()).padStart(2, '0')}`]++;
  return f;
}

/** Messages given by the caller, kept to the same window a read uses. */
function inWindow(messages: Msg[], window: ScanWindow): Msg[] {
  const since = window.since.getTime();
  const until = window.until.getTime();
  return messages.filter((m) => {
    const at = Date.parse(m.at);
    return at >= since && at <= until;
  });
}

/** A newest-first read of the whole window as one read result: a failed batch fails it. */
async function wholeWindow(
  read: (opts: Parameters<typeof readIMessage>[1]) => Promise<ReadResult>,
  window: ScanWindow
): Promise<ReadResult> {
  const r = await readDown(read, { since: window.since, until: window.until });
  if (r.failed) return { ok: false, reason: r.failed };
  // Oldest first, as every other read gives them: an item's time is its conversation's last.
  const messages = r.messages.sort((a, b) => a.at.localeCompare(b.at));
  return { ok: true, last: r.top, messages, held: r.held };
}

/**
 * Everything the messages scanner reads, from `since` to `until`. Messages and WhatsApp are read
 * newest first in batches until the window is whole, so a long history never crowds out its
 * recent days.
 */
export async function readAllMessages(home: string, window: ScanWindow) {
  const { since, until } = window;
  const contacts = await loadContacts(home);
  const [im, wa, alerts] = await Promise.all([
    wholeWindow((o) => readIMessage(home, o, contacts), window),
    wholeWindow((o) => readWhatsApp(home, o, contacts), window),
    readAlerts(home, { since, until })
  ]);
  const messages: Msg[] = [];
  const read: string[] = [];
  const refused: string[] = [];
  const missed: Missed[] = [];
  for (const [name, r] of [
    ['Messages', im],
    ['WhatsApp', wa],
    ['chat alerts', alerts]
  ] as const) {
    if (r.ok) {
      messages.push(...r.messages);
      if (r.messages.length) read.push(name);
    } else {
      if (r.reason === 'denied') refused.push(name);
      const why = missedWhy(r.reason);
      if (why) missed.push({ part: name, why });
    }
  }
  return { messages, read, refused, missed };
}

/**
 * The conversations kept as items, most messages first: the `TOP_CONVERSATIONS` busiest of all,
 * and each app's `PER_APP_CONVERSATIONS` busiest besides, so the app with the chattiest threads
 * never takes every place.
 */
export function busiest(messages: Msg[]): [string, Msg[]][] {
  const byConv = [...groupBy(messages, (m) => `${m.app}|${m.conversation}`)].sort(
    (a, b) => b[1].length - a[1].length
  );
  const kept = new Set(byConv.slice(0, TOP_CONVERSATIONS).map(([key]) => key));
  const perApp = new Map<string, number>();
  for (const [key, msgs] of byConv) {
    const app = msgs[0].app;
    const n = perApp.get(app) ?? 0;
    if (n >= PER_APP_CONVERSATIONS) continue;
    perApp.set(app, n + 1);
    kept.add(key);
  }
  return byConv.filter(([key]) => kept.has(key));
}

export const messagesScanner: Scanner = {
  kind: 'messages',
  label: 'Messages',
  reads:
    os === 'win32'
      ? 'Alerts from chat apps such as Slack, Teams and Discord: who you talk with, when, and what about. Understood on this computer.'
      : 'Messages, WhatsApp, and alerts from Slack, Teams and Signal: who you talk with, when, and what about. Understood on this Mac.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    if (!ctx.deep.messages) throw new ScanSkipped('Messages is off');
    const window: ScanWindow = {
      since: new Date(ctx.now.getTime() - DAYS * 86_400_000),
      until: ctx.now
    };
    const given = ctx.messages ? await ctx.messages : undefined;
    const { messages, read, refused, missed } = given
      ? {
          messages: inWindow(given, window),
          read: ['what the app already read'],
          refused: [],
          missed: []
        }
      : await readAllMessages(ctx.home, window);
    for (const m of missed) ctx.missed(m.part, m.why);
    if (!messages.length) {
      throw new ScanSkipped(
        refused.length
          ? available('full-disk-access')
            ? 'Needs Full Disk Access to read messages'
            : 'Could not read chat alerts'
          : 'No messages found'
      );
    }
    ctx.log(`messages: ${messages.length} from ${read.join(', ')}`);
    const items: RawItem[] = [];

    // One item per app.
    const byApp = groupBy(messages, (m) => m.app);
    for (const [app, msgs] of byApp) {
      const sent = msgs.filter((m) => m.fromMe).length;
      const convs = new Set(msgs.map((m) => m.conversation)).size;
      const groups = new Set(msgs.filter((m) => m.group).map((m) => m.conversation)).size;
      const when = partOfDay(msgs.map((m) => new Date(m.at).getHours()));
      const alertOnly = msgs.every((m) => m.id.startsWith('alert:'));
      items.push({
        source: 'messages',
        kind: 'messaging-app',
        key: app,
        label: app,
        text: alertOnly
          ? `${app}: ${fmt(msgs.length)} message alerts recently, across ${fmt(convs)} channels and people, mostly ${when}.`
          : `${app}: ${fmt(msgs.length)} messages in ${DAYS} days across ${fmt(convs)} conversations (${fmt(groups)} groups); you wrote ${fmt(sent)} of them; busiest ${when}.`,
        weight: msgs.length,
        at: msgs.at(-1)?.at,
        facts: {
          messages: msgs.length,
          sent,
          received: msgs.length - sent,
          conversations: convs,
          groups,
          alertsOnly: alertOnly,
          ...hourFacts(msgs)
        }
      });
    }

    // The conversations you are most in.
    for (const [key, msgs] of busiest(messages)) {
      const first = msgs[0];
      const sent = msgs.filter((m) => m.fromMe).length;
      const who =
        first.conversationName ??
        (first.group ? `a group chat in ${first.app}` : 'someone not in your contacts');
      const when = partOfDay(msgs.map((m) => new Date(m.at).getHours()));
      items.push({
        source: 'messages',
        kind: 'conversation',
        key,
        label:
          first.conversationName ??
          (first.group ? `Group chat (${first.app})` : `Unknown contact (${first.app})`),
        text: `${first.group ? 'Group chat' : 'Conversation'} with ${who} in ${first.app}: ${fmt(msgs.length)} messages in ${DAYS} days, ${fmt(sent)} from you, mostly ${when}.`,
        weight: msgs.length,
        at: msgs.at(-1)?.at,
        facts: {
          app: first.app,
          group: first.group,
          messages: msgs.length,
          sent,
          named: !!first.conversationName,
          ...hourFacts(msgs)
        }
      });
    }

    // Text for topics: newest first, long enough to mean something.
    const bodies = messages
      .filter((m) => m.text.length >= MIN_BODY && !/^https?:\/\/\S+$/.test(m.text))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, MAX_BODIES);
    for (const m of bodies) {
      items.push({
        source: 'messages',
        kind: 'message',
        key: m.id,
        label: `${m.app} message`,
        text: `${m.app} message`,
        weight: 1,
        at: m.at,
        body: m.text.slice(0, 2000)
      });
    }
    return items;
  },
  summarize(items) {
    const apps = items.filter((i) => i.kind === 'messaging-app');
    const n = apps.reduce((s, i) => s + i.weight, 0);
    return `Read ${fmt(n)} messages from ${apps.map((a) => a.label).join(', ')}`;
  }
};
