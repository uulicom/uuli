// The MCP server's read_text: the whole of one document, page or prompt Uuli keeps, or a
// conversation around one message, from a passage id search_thoughts gave. The tool's gate judges
// every passage with the rules as they are now; the user's own words go as they are, anyone
// else's fenced with "Let my AI read the full text" on, names as written.
import { memory, type PassageRow } from '@uuli/memory';
import { passageJudged, type Gate, type Value } from '../gate/index.ts';
import type { PassagePart } from '../gate/types.ts';
import { byUser, passagePart } from './part.ts';

/** The most characters read_text gives. */
export const READ_MAX = 8_000;
/** Messages on each side of the one asked for. */
const AROUND = 20;

const TEXT_OFF =
  'The user turned off "Let my AI read the full text", so no passages can be read. They can turn it on in Uuli\'s Settings, under Your AI.';

/** One passage, or the conversation around one message, as read_text gives it. */
export async function readText(id: string, gate: Gate): Promise<{ value: Value; pieces: number }> {
  if (!gate.fullText) return { value: TEXT_OFF, pieces: 0 };
  const mem = await memory();
  const p = await mem.passage(id.replace(/^passage:/, ''));
  if (!p)
    return {
      value: `Uuli keeps no text with the id ${id}. Use a passage: id from search_thoughts.`,
      pieces: 0
    };
  if (!gate.passages && !byUser(p)) return { value: TEXT_OFF, pieces: 0 };

  let rows: PassageRow[];
  if (p.kind === 'message' || p.kind === 'alert') {
    const r = await mem.db.query<PassageRow>(
      `(select id, source, kind, item, title, text, at, from_me, who, conversation, app from passages
         where conversation = $1 and kind = $2 and at <= $3 order by at desc limit $4)
       union all
       (select id, source, kind, item, title, text, at, from_me, who, conversation, app from passages
         where conversation = $1 and kind = $2 and at > $3 order by at asc limit $4)`,
      [p.conversation, p.kind, p.at, AROUND + 1]
    );
    rows = r.rows.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  } else if (p.kind === 'prompt') rows = [p];
  else rows = await mem.itemPassages(p.item);
  if (!gate.passages) rows = rows.filter(byUser);

  // Judged before the cut, so a held passage gives its room to the next.
  const parts = rows.map((row) => passagePart(row, READ_MAX));
  const kept = (await gate.keep(parts.map((part) => ({ part, text: passageJudged(part) })))).map(
    (k) => k.part
  );
  let used = 0;
  const shown: PassagePart[] = [];
  for (const part of kept) {
    if (used + part.passage.length > READ_MAX) break;
    used += part.passage.length;
    shown.push(part);
  }
  return {
    value: {
      what: p.title,
      text: shown,
      ...(shown.length < kept.length ? { cut: `${kept.length - shown.length} more not shown` } : {})
    },
    pieces: shown.length
  };
}
