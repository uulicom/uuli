// What the user said in a chat with Uuli about one list item, found by id, never by words: the
// chats whose answers cited the item (`chat_messages.refs`) or whose notes changed, closed or added
// it (`chat_messages.noted`). A draft built from the item (Get it ready) reads these, so what a
// chat just settled ("climb till 3, then hers by half 3") is in the draft, not only the item's
// older messages (a blind run, 7 Dec).
import { memory } from '@uuli/memory';

/** The most of the user's chat lines one item carries, and how long each may be. */
export const CHAT_SAID = { lines: 6, chars: 400, before: 2 } as const;

interface Row {
  id: string;
  chat_id: string;
  role: 'you' | 'uuli';
  text: string;
  refs: string[] | null;
  noted:
    { changed?: { id?: string }[]; items?: { id?: string }[]; added?: { id?: string }[] }[] | null;
  created_at: string;
}

/** Whether a user line's own notes changed, closed or added the item. */
const notedIt = (r: Row, id: string): boolean =>
  (r.noted ?? []).some((n) =>
    [...(n.changed ?? []), ...(n.items ?? []), ...(n.added ?? [])].some((x) => x?.id === id)
  );

/**
 * The user's own lines in the newest chat that touched list item `id`, oldest first: each line
 * whose note named the item or whose answer cited it, with up to `CHAT_SAID.before` of their
 * lines just before the first (where the choice was talked through), at most `CHAT_SAID.lines`,
 * each cut to `CHAT_SAID.chars`. Their words, never Uuli's: an answer is not a source.
 */
export async function chatLinesAbout(id: string): Promise<string[]> {
  const db = (await memory()).db;
  const ref = `item:${id}`;
  const touched = await db.query<{ chat_id: string; at: string }>(
    `select chat_id, max(created_at) as at from chat_messages
      where (role = 'uuli' and not failed and refs ? $1)
         or (role = 'you' and noted is not null and noted::text like $2)
      group by chat_id order by at desc limit 3`,
    // The id in quotes, as the notes hold it: a candidate only, `notedIt` reads the note itself.
    [ref, `%${JSON.stringify(id)}%`]
  );
  for (const { chat_id } of touched.rows) {
    const rows = (
      await db.query<Row>(
        `select id, chat_id, role, text, refs, noted, created_at from chat_messages
          where chat_id = $1 and not failed order by created_at`,
        [chat_id]
      )
    ).rows;
    const lines = linesTied(rows, id);
    if (lines.length) return lines;
  }
  return [];
}

/** The user's lines in one chat tied to the item, with the few before the first, oldest first. */
function linesTied(rows: Row[], id: string): string[] {
  const ref = `item:${id}`;
  // A user line is tied when its own note named the item or the answer after it cited it.
  const tied = new Set<number>();
  rows.forEach((r, i) => {
    if (r.role !== 'you') return;
    const answer = rows.slice(i + 1).find((x) => x.role === 'uuli');
    if (notedIt(r, id) || (answer?.refs ?? []).includes(ref)) tied.add(i);
  });
  if (!tied.size) return [];
  const first = Math.min(...tied);
  const last = Math.max(...tied);
  const mine = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.role === 'you');
  const from = mine.findIndex(({ i }) => i === first);
  return mine
    .slice(Math.max(0, from - CHAT_SAID.before))
    .filter(({ i }) => i <= last)
    .map(({ r }) => r.text.replace(/\s+/g, ' ').trim().slice(0, CHAT_SAID.chars))
    .filter(Boolean)
    .slice(-CHAT_SAID.lines);
}
