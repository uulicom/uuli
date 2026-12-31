// A chat's title where others may see the screen: the sidebar, the chat list, ⌘K, Settings and
// What you told Uuli. A private chat shows "Private chat, 7 Dec" there, with its last line left
// out too; its real title shows only inside the chat. A chat is private when the user marked it so
// from its menu, or, unless they chose to show its title, when a rule tool call in it made a
// privacy rule. The open conversation shows its answers in full.
// docs/decisions/2026-12-08_private-chat-titles.md and
// docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md.
import { dateWords, dayOf } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Guardrail } from '@uuli/contract';

/** A chat row as the list reads it, with the user's choice for its title. */
export interface TitledChat {
  id: string;
  title: string;
  created_at: string | Date;
  last?: string | null;
  /** null follows the rules; true the user marked it private; false they show its title. */
  title_private?: boolean | null;
}

/** The title a private chat shows in lists: "Private chat, 7 Dec", with the year when not this one. */
export function privateTitle(at: string | Date, now = new Date()): string {
  return `Private chat, ${dateWords(dayOf(new Date(at)), now)}`;
}

/**
 * The chats private now: marked so from their menu, or one of their answers made a rule that
 * covers its thing on the user's screens. Their words are never read for it.
 */
export async function markedPrivate(
  rows: Pick<TitledChat, 'id' | 'title_private'>[],
  db?: Pick<import('@uuli/memory').Db, 'query'>
): Promise<Set<string>> {
  const out = new Set(rows.filter((c) => c.title_private === true).map((c) => c.id));
  const ids = rows.filter((c) => c.title_private == null).map((c) => c.id);
  if (!ids.length) return out;
  const made = await (db ?? (await memory()).db).query<{
    chat_id: string;
    rules: Partial<Guardrail & { offer: true; act: string; left: unknown }>[];
  }>(
    `select chat_id, rules from chat_messages
     where chat_id = any($1::text[]) and rules is not null and jsonb_typeof(rules) = 'array'
       and jsonb_array_length(rules) > 0`,
    [ids]
  );
  for (const r of made.rows)
    // A rule made or changed here; a card that only says what a draft left out is not one.
    if (r.rules.some((g) => !g.offer && !g.left && g.act !== 'removed')) out.add(r.chat_id);
  return out;
}

/**
 * The rows as lists show them: a private chat's title is "Private chat, <day>", its last line is
 * left out, and `private` says so; `marked` is the user's own choice, for the menu.
 */
export async function shownChats<T extends TitledChat>(
  rows: T[]
): Promise<(T & { private: boolean })[]> {
  const kept = await markedPrivate(rows).catch((e: unknown) => {
    console.error('uuli: private chats could not be read', e);
    // If rule lookup failed, only show chat text when the user explicitly chose to show it.
    return new Set(rows.filter((c) => c.title_private !== false).map((c) => c.id));
  });
  return rows.map((c) =>
    kept.has(c.id)
      ? {
          ...c,
          title: privateTitle(c.created_at),
          sidebarTitle: undefined,
          last: null,
          private: true
        }
      : { ...c, private: false }
  );
}

/** One chat's title as lists show it, or null when there is no such chat. */
export async function shownTitle(id: string): Promise<string | null> {
  const r = await (
    await memory()
  ).db.query<TitledChat>(`select id, title, created_at, title_private from chats where id = $1`, [
    id
  ]);
  if (!r.rows[0]) return null;
  return (await shownChats(r.rows))[0].title;
}

/**
 * The user's choice from a chat's menu: true marks it private, false shows its title even when a
 * rule names it, null lets the rules decide again. Returns false when there is no such chat.
 */
export async function markPrivate(id: string, on: boolean | null): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query(`update chats set title_private = $2 where id = $1 returning id`, [id, on]);
  if (r.rows.length) await (await import('./coordination.ts')).invalidateCoordination([id]);
  if (r.rows.length && on === false) {
    const { restoreWorkflowInputs } = await import('./workflows/input.ts');
    await restoreWorkflowInputs((await memory()).db);
  } else if (r.rows.length) {
    const { forgetPrivateQuestions } = await import('./ai/recovery.ts');
    await forgetPrivateQuestions(id);
  }
  return r.rows.length > 0;
}

/** Leave the privacy choice and last message time untouched. */
export async function renameChat(id: string, title: string): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query('update chats set title = $2, title_renamed = true where id = $1 returning id', [
    id,
    title
  ]);
  return r.rows.length > 0;
}
