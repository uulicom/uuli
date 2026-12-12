// The user's own chats found by what was said in them, not only by their titles: Chats > Search
// chats and ⌘K. Every word typed must start a word somewhere in the chat (its title or any line,
// theirs or Uuli's). A private chat is found too: its title stays "Private chat, <day>", and the
// matching line stays private until the chat is opened. A line a rule covers on the
// user's screens, a secret or a one-time code never shows its words
// (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Read on this Mac for the user's own screen;
// nothing is sent. Decision: docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md.
import { looksLikeOneTimeCode, looksSecret } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { markedPrivate, type TitledChat } from './chat-privacy.ts';
import { openMatcher } from './gate/match.ts';

/** The most chats one search gives. */
export const CHATS_FOUND = 20;
/** How long the line under a found chat is. */
export const SNIPPET_CHARS = 140;
/** The most lines read for one search, newest first. */
const LINES_READ = 3_000;

/** One chat found by its words. */
export interface ChatFound {
  id: string;
  /**
   * The line that holds most of the words, cut around the first; the title when only the title
   * holds them. Absent when a rule keeps it from everyone, or it looks like a secret or a code.
   */
  snippet?: string;
}

/** The words typed, lower case, two letters or more, at most eight. */
export function chatWords(q: string): string[] {
  return [
    ...new Set((q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 2))
  ].slice(0, 8);
}

/** Whether `word` starts a word in `text`. */
const starts = (text: string, word: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${word}`, 'iu').test(text);

/** A line cut to about `max` characters around the first word found in it. */
export function snippetOf(text: string, words: string[], max = SNIPPET_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const lower = flat.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), flat.length);
  const from = Math.max(0, Math.min(at - Math.floor(max / 3), flat.length - max));
  const cut = flat.slice(from, from + max).trim();
  return `${from > 0 ? '…' : ''}${cut}${from + max < flat.length ? '…' : ''}`;
}

/**
 * The chats whose title and lines together hold every word of `q`, newest first, each with the
 * line that holds most of them.
 */
export async function searchChats(q: string): Promise<ChatFound[]> {
  const words = chatWords(q);
  if (!words.length) return [];
  const db = (await memory()).db;
  // Any word, read as a word start; each chat then needs all of them.
  const any = `(^|[^[:alnum:]])(${words.join('|')})`;
  const [titles, lines] = await Promise.all([
    db.query<{ id: string; title: string | null }>(
      `select id, title from chats where coalesce(title, '') ~* $1`,
      [any]
    ),
    db.query<{ chat_id: string; text: string; created_at: Date | string }>(
      `select chat_id, text, created_at from chat_messages
        where text ~* $1 order by created_at desc limit $2`,
      [any, LINES_READ]
    )
  ]);
  const byChat = new Map<string, { title: string; lines: string[]; at: number }>();
  const entry = (id: string) => {
    let e = byChat.get(id);
    if (!e) byChat.set(id, (e = { title: '', lines: [], at: 0 }));
    return e;
  };
  for (const t of titles.rows) entry(t.id).title = t.title ?? '';
  for (const l of lines.rows) {
    const e = entry(l.chat_id);
    e.lines.push(l.text);
    e.at = Math.max(e.at, new Date(l.created_at).getTime());
  }
  const found: { id: string; at: number; best: string | null }[] = [];
  for (const [id, e] of byChat) {
    const all = [e.title, ...e.lines].join('\n');
    if (!words.every((w) => starts(all, w))) continue;
    // A private chat's list shows a neutral title, so even a title match brings its line.
    const best =
      e.lines
        .map((text) => ({ text, n: words.filter((w) => starts(text, w)).length }))
        .sort((a, b) => b.n - a.n)[0]?.text ??
      (e.title || null);
    found.push({ id, at: e.at, best });
  }
  found.sort((a, b) => b.at - a.at);
  const top = found.slice(0, CHATS_FOUND);
  // A line that holds a secret or a code shows no words.
  if (!top.length) return [];
  const rows = await db.query<TitledChat>(
    'select id, title, created_at, title_private from chats where id = any($1::text[])',
    [top.map((f) => f.id)]
  );
  const privateIds = await markedPrivate(rows.rows);
  const lined = top.filter((f) => f.best !== null && !privateIds.has(f.id));
  const holds = lined.length
    ? await openMatcher()
        .then((m) => m.holds(lined.map((f) => ({ text: f.best!, mine: true }))))
        .then((h) => h.map((x) => x !== null))
        .catch(() => lined.map(() => true))
    : [];
  const hidden = new Set(
    lined.flatMap((f, i) =>
      holds[i] || looksSecret(f.best!) || looksLikeOneTimeCode(f.best!) ? [f.id] : []
    )
  );
  return top.map((f) =>
    f.best && !privateIds.has(f.id) && !hidden.has(f.id)
      ? { id: f.id, snippet: snippetOf(f.best, words) }
      : { id: f.id }
  );
}
