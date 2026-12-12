// Import from Open Brain (docs/decisions/2026-12-01_uuli-keeps-the-full-text.md): the
// thoughts an Open Brain user saved come into Uuli as things they told it, word for word, from
// the JSON file Open Brain's backup makes (`thoughts-YYYY-MM-DD.json`, an array of rows with
// content, metadata and created_at). The file is read on this Mac; nothing is fetched.
//
// Each thought passes the door like anything the user types, becomes their own claim dated when
// they first saved it, and a passage, so search finds it by meaning and by words. Running it again
// adds nothing new: a thought already kept in the same words is kept once. "Remove what was
// imported" takes every one out again.
import { readFile } from 'node:fs/promises';
import type { Claim, EventId } from '@uuli/contract';
import { memory, type PassageInput } from '@uuli/memory';
import { embed } from '@uuli/models';
import { judge } from '../core/door.ts';
import { thoughtText } from '../mcp-thoughts.ts';
import { toldClaim, toldHandle } from '../truth/formed.ts';
import { ownLinesFrom, standing } from '../truth/now.ts';
import { deleteToldLines } from '../truth/sweep.ts';
import { logYou, YOU } from '../you.ts';

/** One Open Brain row, as much of it as Uuli reads. */
export interface ObThought {
  id?: string | number;
  content?: string;
  text?: string;
  created_at?: string;
  metadata?: { type?: string; topics?: string[]; people?: string[] } & Record<string, unknown>;
}

/** The start of every import's logged event id: a claim resting on one was imported. */
const IMPORT = 'you:import:';

/** A thought brought in from another second brain, such as Open Brain. */
export const imported = (c: Pick<Claim, 'evidence'>): boolean =>
  c.evidence.some((e) => e.startsWith(IMPORT));

/** The passages' source and kind: Forget and "Remove what was imported" find them by it. */
export const OB_SOURCE = 'open-brain';

/**
 * The thoughts in an Open Brain export: a JSON array of rows, an object with a `thoughts` array,
 * or one row per line. Throws when it is none of these.
 */
export function readOpenBrain(raw: string): ObThought[] {
  const t = raw.trim();
  if (!t) return [];
  try {
    const j = JSON.parse(t) as unknown;
    if (Array.isArray(j)) return j as ObThought[];
    if (j && typeof j === 'object' && Array.isArray((j as { thoughts?: unknown }).thoughts))
      return (j as { thoughts: ObThought[] }).thoughts;
  } catch {
    // Not one JSON value: one row per line.
    const rows = t
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as ObThought);
    if (rows.length) return rows;
  }
  throw new Error('This is not an Open Brain export: expected a list of thoughts.');
}

export interface Imported {
  found: number;
  imported: number;
  already: number;
  held: Record<string, number>;
}

const BATCH = 64;

/** Imports an Open Brain export, from its text or a file on this Mac. */
export async function importOpenBrain(from: {
  content?: string;
  path?: string;
}): Promise<Imported> {
  const raw = from.content ?? (from.path ? await readFile(from.path, 'utf8') : '');
  const rows = readOpenBrain(raw);
  const mem = await memory();
  const out: Imported = { found: rows.length, imported: 0, already: 0, held: {} };
  const seen = new Set<string>();
  const todo: { text: string; id: string; row: ObThought }[] = [];
  for (const row of rows) {
    const text = thoughtText(String(row.content ?? row.text ?? ''));
    if (!text) continue;
    const id = toldHandle(text);
    if (seen.has(id)) continue;
    seen.add(id);
    if ((await standing({ handles: [id], sources: ['you'] })).length) {
      out.already++;
      continue;
    }
    const d = await judge(YOU, { words: text });
    if (d.action === 'drop') {
      const c = d.category ?? 'custom';
      out.held[c] = (out.held[c] ?? 0) + 1;
      continue;
    }
    todo.push({ text, id, row });
  }

  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const vectors = await embed(batch.map((t) => t.text));
    const passages: PassageInput[] = [];
    for (const [n, t] of batch.entries()) {
      const logged = await logYou('import', { words: t.text, from: OB_SOURCE });
      if (!logged.id) continue;
      const at = validDate(t.row.created_at) ?? new Date().toISOString();
      await toldClaim(t.text, {
        handle: t.id,
        action: 'import',
        evidence: [logged.id as EventId],
        receipts: [{ source: 'Open Brain', detail: describe(t.row) }],
        saidAt: at,
        // Search finds it; What they told Uuli, sent with every question, leaves it out.
        origin: OB_SOURCE
      });
      const key = `ob:${t.row.id ?? t.id}`;
      passages.push({
        id: key,
        source: OB_SOURCE,
        kind: 'thought',
        item: key,
        title: describe(t.row),
        text: t.text,
        at,
        from_me: true,
        embedding: vectors[n]
      });
      out.imported++;
    }
    await mem.upsertPassages(passages);
  }
  return out;
}

/** "Open Brain idea about Lisbon, running": its type and topics, as Open Brain kept them. */
function describe(row: ObThought): string {
  const type = typeof row.metadata?.type === 'string' ? row.metadata.type : 'thought';
  const topics = Array.isArray(row.metadata?.topics)
    ? row.metadata.topics.filter((x): x is string => typeof x === 'string').slice(0, 3)
    : [];
  return `Open Brain ${type}${topics.length ? ` about ${topics.join(', ')}` : ''}`;
}

function validDate(s: string | undefined): string | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** One count per imported thought: its claims share a handle. */
const thoughts = (cs: Claim[]) => new Set(cs.map((c) => c.handle ?? c.id)).size;

/** Takes every imported thought out again: its claims and its passage. Returns how many. */
export async function removeOpenBrain(): Promise<number> {
  const mem = await memory();
  const lines = await ownLinesFrom(IMPORT);
  await deleteToldLines(
    [],
    lines.map((c) => c.id)
  );
  await logYou('remove-import', { from: OB_SOURCE, count: String(thoughts(lines)) });
  await mem.deletePassages({ source: OB_SOURCE });
  return thoughts(lines);
}

/** How many imported thoughts Uuli holds. */
export async function importedCount(): Promise<number> {
  return thoughts((await ownLinesFrom(IMPORT)).filter((c) => c.status !== 'retired'));
}
