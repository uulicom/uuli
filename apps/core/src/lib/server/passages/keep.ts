// The full text (docs/decisions/2026-12-01_uuli-keeps-the-full-text.md): what the
// scan read with the user's yes (documents, page titles, searches, commit subjects, AI prompts,
// calendar titles) is kept as passages on this Mac, so Uuli and the user's own AI can answer
// specifics instead of topic keywords. Messages come in through their own processor
// (`processors/passages.ts`), which knows who said what.
//
// Every passage passes the guard before it lands: no secret, nothing a never-store rule or a
// built-in category the user left on names. What is held is counted by category, never kept.
import type { Guardrail, RawItem, SourceKind } from '@uuli/contract';
import { decide, itemId, rulesFor, spokenPassages, TURN_SEP } from '@uuli/funnel';
import { breathe, memory, type PassageInput } from '@uuli/memory';

/** The most passages one document gives. */
export const DOC_PASSAGES = 25;
/** About how long a document's passage is, in characters. */
export const DOC_PASSAGE_CHARS = 800;
/** The body kinds a scan keeps as passages. Messages and alerts come from the log instead. */
export const SCAN_PASSAGE_KINDS = ['doc', 'page', 'search', 'commit', 'prompt', 'event'] as const;
const KEPT = new Set<string>(SCAN_PASSAGE_KINDS);

/** One scanned body as its passages, before the guard. */
export function passagesOf(item: RawItem, id = itemId(item)): PassageInput[] {
  const body = item.body?.replace(/\s+/g, ' ').trim();
  if (!body || !KEPT.has(item.kind)) return [];
  // Words a scan gave (macOS's text recognition) say so in their title, so an answer can too.
  const scanned = item.kind === 'doc' && Number(item.facts?.scanned) > 0;
  const base = {
    source: item.source,
    kind: item.kind,
    item: id,
    title: item.label ? (scanned ? `${item.label} (read from a scan)` : item.label) : null,
    at: item.at ?? null,
    from_me:
      item.kind === 'prompt' || item.kind === 'commit' || item.kind === 'search' ? true : null,
    // A page's address goes with its words, so an answer can give the link.
    url: item.kind === 'page' && typeof item.facts?.url === 'string' ? item.facts.url : null
  };
  // Each typed turn needs its own guard and search hit, even late in a long session.
  if (item.kind === 'prompt')
    return body
      .split(TURN_SEP)
      .flatMap((turn, n) =>
        turn.trim() ? [{ ...base, id: `${id}:${n}`, text: turn.trim().slice(0, 2_000) }] : []
      );
  if (item.kind !== 'doc') return [{ ...base, id: `${id}:0`, text: body.slice(0, 2_000) }];
  let parts = spokenPassages(body, DOC_PASSAGE_CHARS);
  if (!parts.length) parts = [body.slice(0, DOC_PASSAGE_CHARS * 2)];
  return parts.slice(0, DOC_PASSAGES).map((text, n) => ({ ...base, id: `${id}:${n}`, text }));
}

/** The guard's word on one passage: null to keep it, else the category that held it. */
export function heldBy(item: RawItem, text: string, rules: Guardrail[]): string | null {
  const d = decide({ ...item, body: text }, rules);
  return d.action === 'drop' ? (d.category ?? 'custom') : null;
}

export interface KeptScan {
  kept: number;
  gone: number;
  held: Map<string, number>;
}

/**
 * Keeps the scan's bodies as passages. For each source read in full, passages of items the scan
 * no longer found go, and a changed item's passages are replaced together.
 */
export async function keepScanPassages(
  bodies: RawItem[],
  readInFull: ReadonlySet<SourceKind>
): Promise<KeptScan> {
  const mem = await memory();
  const rules = rulesFor('scan', await mem.guardrails());
  const held = new Map<string, number>();
  const rows: PassageInput[] = [];
  const keepIds = new Map<string, string[]>();
  for (const item of bodies) {
    // Thousands of passages through the guard: the server's thread is given back as it goes.
    await breathe();
    const id = itemId(item);
    const parts = passagesOf(item, id);
    if (!parts.length) continue;
    const kept: string[] = [];
    for (const p of parts) {
      // A document is up to 25 passages, each through the guard.
      await breathe();
      const why = heldBy(item, p.text, rules);
      if (why) held.set(why, (held.get(why) ?? 0) + 1);
      else {
        rows.push(p);
        kept.push(p.id);
      }
    }
    keepIds.set(id, kept);
  }
  await mem.upsertPassages(rows);
  // A changed item keeps only the passages it has now.
  let gone = 0;
  for (const [item, ids] of keepIds) {
    if (ids.length) gone += await mem.prunePassages([item], ids);
    else gone += await mem.deletePassages({ items: [item] });
  }
  // An item a fully read source no longer has goes with its passages.
  const found = new Set(keepIds.keys());
  for (const source of readInFull) {
    const stored = await mem.passageItems(source, [...SCAN_PASSAGE_KINDS]);
    const missing = stored.filter((i) => !found.has(i));
    if (missing.length) gone += await mem.deletePassages({ items: missing });
  }
  return { kept: rows.length, gone, held };
}
