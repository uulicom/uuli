// Where a list item came from, for its card: the line that names its app and place, the read of
// its conversation and the press that opens its app. Plain TypeScript, so tests drive it.
// docs/decisions/2026-12-11_an-item-shows-the-words-it-rests-on.md
import { get, send } from '#lib/api.ts';
import type { KeeperView } from './types.ts';

/** One line of the conversation an item came from (`lib/server/watch/source.ts`). */
export interface SourceLine {
  id: string;
  at: string;
  who: string | null;
  mine: boolean;
  text: string;
  evidence: boolean;
}

export interface ItemSource {
  app: string | null;
  where: string | null;
  quote: string | null;
  lines: SourceLine[];
  opens: boolean;
}

/**
 * Whether the item came from a message Uuli read, so it has a source to show. By the message it
 * rests on, never by who last changed it: an item the user corrected keeps its source.
 */
export const hasSource = (k: Pick<KeeperView, 'app' | 'conversation' | 'evidence'>): boolean =>
  !!k.app && !!k.conversation && !!k.evidence?.length;

/**
 * Where it came from in a few words: the app, then the channel or group, else the person
 * ("Slack · #garden (Allotment)", "Messages · Rosa").
 */
export function sourcePlace(k: Pick<KeeperView, 'app' | 'channel' | 'who'>): string {
  return [k.app, k.channel ?? k.who].filter(Boolean).join(' · ');
}

/** The quote to show under the title: only when it says less than the whole line shown above. */
export function shownQuote(k: Pick<KeeperView, 'quote' | 'detail' | 'title'>): string | null {
  const q = k.quote?.trim();
  if (!q || q === k.detail?.trim() || q === k.title.trim()) return null;
  return q;
}

/** The conversation around an item's messages; throws when the core refuses. */
export async function readSource(id: string): Promise<ItemSource> {
  const r = await get<{ ok: boolean; source: ItemSource }>(
    `/api/keepers/source?id=${encodeURIComponent(id)}`
  );
  return r.source;
}

/** What "Open in <app>" says once pressed. */
export const OPENED = {
  chat: (app: string) => `Opened the conversation in ${app}.`,
  app: (app: string) => `Opened ${app}. Uuli cannot jump to the message itself.`,
  not: (app: string) => `${app} did not open.`
};

/** Opens the app the item came from, on the user's click, and says what opened. */
export async function openSource(id: string, app: string): Promise<string> {
  try {
    const r = await send<{ ok: boolean; opened?: 'chat' | 'app' | 'no-app'; reason?: string }>(
      '/api/keepers/source',
      'POST',
      { id }
    );
    if (r.opened === 'chat') return OPENED.chat(app);
    if (r.opened === 'app') return OPENED.app(app);
    return r.reason ?? OPENED.not(app);
  } catch {
    return OPENED.not(app);
  }
}
