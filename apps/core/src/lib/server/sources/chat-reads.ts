// How each chat app's last read went, and Contacts', said on the reading screen and in Settings
// ("What Uuli has read"), so one app read while another was refused, failed or gave nothing is
// never silent. Counts and dates only, never a name or a message.
// Why: docs/decisions/2026-12-08_messages-read-newest-first-and-say-what-they-missed.md.
import { DAY_MS, dateWords, dayOf } from '@uuli/contract';
import type { ContactsRead } from '@uuli/funnel';
import { memory } from '@uuli/memory';

const SETTING = 'chat-reads';

/** The chat apps read from their own databases, as each `Msg.app` names them. */
export const CHAT_APPS = ['Messages', 'WhatsApp'] as const;
export type ChatApp = (typeof CHAT_APPS)[number];

/** How one app's last read went: read, refused, failed, or not on this Mac. */
export type AppRead = 'read' | 'denied' | 'unreadable' | 'missing';

/** One app's last read, and the newest message Uuli has read from it, ever. */
export interface ChatRead {
  state: AppRead;
  /** ISO time of the newest message ever read from it; absent when none was. */
  newest?: string;
  /** When this was noted. */
  at: string;
}

export interface ChatReads {
  apps: Partial<Record<ChatApp, ChatRead>>;
  contacts?: { state: ContactsRead; at: string };
}

/** An app whose newest message is this much older than another's reads as not kept up to date. */
const BEHIND_MS = 30 * DAY_MS;

/** The saved state, checked. */
export async function chatReads(): Promise<ChatReads> {
  const saved = await (await memory()).getSetting<ChatReads>(SETTING);
  return { apps: saved?.apps ?? {}, ...(saved?.contacts ? { contacts: saved.contacts } : {}) };
}

/**
 * Notes one read: each app's state, the newest message it gave (kept when this read gave none),
 * and how Contacts went. An app that is not on this Mac and never gave anything is left out.
 */
export async function noteChatReads(
  read: Partial<Record<ChatApp, { state: AppRead; newest?: string }>>,
  contacts: ContactsRead,
  at: Date
): Promise<void> {
  const was = await chatReads();
  const apps: ChatReads['apps'] = { ...was.apps };
  for (const app of CHAT_APPS) {
    const r = read[app];
    if (!r) continue;
    const before = was.apps[app]?.newest;
    const newest = [before, r.newest]
      .filter((t): t is string => !!t)
      .sort()
      .at(-1);
    apps[app] = { state: r.state, ...(newest ? { newest } : {}), at: at.toISOString() };
  }
  await (
    await memory()
  ).setSetting(SETTING, { apps, contacts: { state: contacts, at: at.toISOString() } });
}

/** Forgets every app's state, with Forget of Messages. */
export async function forgetChatReads(): Promise<void> {
  await (await memory()).setSetting(SETTING, { apps: {} });
}

/**
 * What the user should know about the chat apps, one sentence each, for the reading screen and
 * Settings: an app refused or failed while it is on this Mac, an app that gave nothing while
 * another gave messages, an app whose newest message is far behind another's (Messages in iCloud
 * off), and Contacts refused, failed or empty while Messages read (its chats show no names).
 * Empty when all is well. `fullDisk` says whether the Mac's permission is Full Disk Access.
 */
export function chatReadNotes(r: ChatReads, now: Date, fullDisk = true): string[] {
  const notes: string[] = [];
  const read = CHAT_APPS.filter((a) => r.apps[a]?.state === 'read');
  const newestOf = (a: ChatApp) => r.apps[a]?.newest;
  const freshest = read
    .map(newestOf)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  for (const app of CHAT_APPS) {
    const s = r.apps[app];
    if (!s) continue;
    if (s.state === 'denied')
      notes.push(
        fullDisk
          ? `${app} couldn't be read: it needs Full Disk Access.`
          : `${app} couldn't be read: it needs your permission.`
      );
    else if (s.state === 'unreadable') notes.push(`${app} couldn't be read on the last try.`);
    else if (s.state !== 'read') continue;
    else if (!s.newest) {
      if (freshest) notes.push(`${app} gave no messages to read.`);
    } else if (freshest && Date.parse(freshest) - Date.parse(s.newest) > BEHIND_MS)
      notes.push(`${app} read only up to ${dateWords(dayOf(new Date(s.newest)), now)}.`);
  }
  const imessage = r.apps.Messages;
  if (imessage && imessage.state === 'read' && r.contacts) {
    const shows = 'so Messages chats show numbers, not names.';
    if (r.contacts.state === 'denied')
      notes.push(`Contacts couldn't be read: it needs your permission, ${shows}`);
    else if (r.contacts.state === 'unreadable') notes.push(`Contacts couldn't be read, ${shows}`);
    else if (r.contacts.state === 'empty')
      notes.push(`Contacts on this Mac holds no cards, ${shows}`);
  }
  return notes;
}
