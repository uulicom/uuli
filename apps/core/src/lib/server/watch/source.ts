// Where a list item came from: the app, the place in it, the words the job rests on and the
// conversation around its messages, for the item's card. Read on this Mac for the user's own
// screen; nothing here leaves. Opening the app it came from happens only on the user's click.
// docs/decisions/2026-12-11_an-item-shows-the-words-it-rests-on.md,
// docs/decisions/2026-12-11_an-item-opens-where-it-came-from-on-your-click.md
import { ALERT_APPS } from '@uuli/funnel';
import type { Db } from '@uuli/memory';
import { isSandboxed, isUnavailable, openApp, type Unavailable } from '@uuli/platform';
import { isScratchCopy } from '../homes.ts';
import { listRow } from '../truth/list.ts';
import type { Keeper } from './keepers.ts';

/** How many lines before the item's first message, and after it, the card shows. */
const BEFORE = 6;
const AFTER = 8;
/** How many lines before each later message the item rests on. */
const BEFORE_LATER = 2;
/** How far back the lines before go, in days. */
const DAYS = 3;

/** One line of the conversation an item came from. */
export interface SourceLine {
  /** The kept passage's id: the line's key on the card. */
  id: string;
  at: string;
  /** Who said it; null for the user's own line or when no name is known. */
  who: string | null;
  mine: boolean;
  text: string;
  /** One of the messages the item rests on. */
  evidence: boolean;
}

/** Where an item came from, as its card shows it. */
export interface ItemSource {
  app: string | null;
  /** The channel, group or person it came from, as the app names it. */
  where: string | null;
  quote: string | null;
  lines: SourceLine[];
  /** Whether "Open in <app>" can show: an app Uuli knows how to bring forward. */
  opens: boolean;
}

/** The apps Uuli reads from their own stores, by bundle id. */
const OWN_APPS: Record<string, string> = {
  Messages: 'com.apple.MobileSMS',
  WhatsApp: 'net.whatsapp.WhatsApp',
  Mail: 'com.apple.mail'
};

/**
 * The bundle ids an app's name stands for, from Uuli's own tables only. An app with two builds
 * (Teams, Telegram) has two, tried in turn.
 */
function bundlesOf(app: string | null): string[] {
  if (!app) return [];
  if (OWN_APPS[app]) return [OWN_APPS[app]];
  return Object.entries(ALERT_APPS)
    .filter(([, name]) => name === app)
    .map(([bundle]) => bundle);
}

/**
 * Whether an item came from a message Uuli read: it rests on one, in a conversation of an app.
 * What the user typed has no conversation.
 */
const fromMessage = (k: Pick<Keeper, 'app' | 'conversation' | 'evidence'>): boolean =>
  !!k.app && !!k.conversation && k.evidence.length > 0;

/**
 * A link that opens the item's own one-to-one chat: Messages by the handle (a number or an
 * address), WhatsApp by the number. Null for a group, a channel or any other app, which open the
 * app alone.
 */
export function chatLink(k: Pick<Keeper, 'app' | 'conversation' | 'channel'>): string | null {
  const c = k.conversation?.trim();
  if (!c || k.channel) return null;
  if (k.app === 'Messages' && /^(\+?\d{7,15}|[^\s@;]+@[^\s@;]+\.[^\s@;]+)$/.test(c))
    return `imessage://${encodeURIComponent(c)}`;
  const phone = k.app === 'WhatsApp' ? /^(\d{7,15})@s\.whatsapp\.net$/.exec(c)?.[1] : null;
  return phone ? `whatsapp://send?phone=${phone}` : null;
}

interface Row {
  id: string;
  text: string;
  from_me: boolean | null;
  who: string | null;
  at: Date;
}

/**
 * The item's source: its quote, every kept message it rests on, and the lines around them, from
 * the kept passages of its conversation in its own app. Only messages and alerts: never a mail's
 * attachment, and never the same address's conversation in another app.
 */
export async function itemSource(db: Db, id: string): Promise<ItemSource | null> {
  const k = await listRow(id);
  if (!k) return null;
  // A message's passage is kept under its id with this prefix (`processors/passages.ts`).
  const evidence = k.evidence.map((e) => `msg:${e}`);
  const MESSAGES = `source in ('messages', 'mail') and kind in ('message', 'alert')
    and conversation = $1 and app = $2`;
  const cols = 'id, text, from_me, who, at';
  const rows = new Map<string, Row>();
  if (k.conversation && k.app) {
    const place = [k.conversation, k.app];
    const rest = await db.query<Row>(
      `select ${cols} from passages where ${MESSAGES} and id = any($3::text[])`,
      [...place, evidence]
    );
    // The lines around its first message, then the few before each later one it rests on.
    const anchors: { at: string; before: number; after: number }[] = [
      { at: new Date(k.found).toISOString(), before: BEFORE + 1, after: AFTER },
      ...rest.rows
        .filter((m) => new Date(m.at).getTime() > new Date(k.found).getTime())
        .map((m) => ({ at: new Date(m.at).toISOString(), before: BEFORE_LATER + 1, after: 0 }))
    ];
    for (const a of anchors) {
      const near = await db.query<Row>(
        `(select ${cols} from passages
            where ${MESSAGES} and at <= $3::timestamptz
              and at >= $3::timestamptz - make_interval(days => $4)
            order by at desc limit $5)
         union all
         (select ${cols} from passages where ${MESSAGES} and at > $3::timestamptz
            order by at asc limit $6)`,
        [...place, a.at, DAYS, a.before, a.after]
      );
      for (const m of near.rows) rows.set(m.id, m);
    }
    for (const m of rest.rows) rows.set(m.id, m);
  }
  const rests = new Set(evidence);
  const lines = [...rows.values()]
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || a.id.localeCompare(b.id))
    .map((m) => ({
      id: m.id,
      at: new Date(m.at).toISOString(),
      who: m.from_me ? null : m.who,
      mine: !!m.from_me,
      text: m.text.slice(0, 1200),
      evidence: rests.has(m.id)
    }));
  return {
    app: k.app,
    where: k.channel ?? k.who,
    quote: k.quote ?? null,
    lines,
    opens: fromMessage(k) && bundlesOf(k.app).length > 0
  };
}

/** What a press on "Open in <app>" did. */
export type Opened = 'chat' | 'app' | 'no-app' | Unavailable;

/**
 * Opens where an item came from, on the user's click: its own one-to-one chat where the app has a
 * link for it, else the app. Only an item that came from a message, and only that message's own
 * app, by a bundle id from Uuli's tables: the link is handed to that app, never to whichever app
 * the system would pick. A scratch copy or a test opens nothing on this Mac.
 */
export async function openSource(id: string): Promise<Opened> {
  const k = await listRow(id);
  const bundles = bundlesOf(k?.app ?? null);
  if (!k || !fromMessage(k) || !bundles.length || isScratchCopy() || isSandboxed()) return 'no-app';
  const link = chatLink(k);
  for (const bundle of bundles) {
    if (link) {
      const chat = await openApp(bundle, link);
      if (isUnavailable(chat)) return chat;
      if (chat) return 'chat';
    }
    const app = await openApp(bundle);
    if (isUnavailable(app)) return app;
    if (app) return 'app';
  }
  return 'no-app';
}
