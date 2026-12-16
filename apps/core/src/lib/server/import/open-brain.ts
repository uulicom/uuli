// Imported thoughts follow the same guardrails and removal path as other words the user typed.
import { createHash } from 'node:crypto';
import { apply } from '../truth/apply.ts';
import { memory, writePassages, type Tx } from '@uuli/memory';
import type { Claim, ClaimId, EventId } from '@uuli/contract';
import { embed } from '@uuli/models';
import { judge } from '../core/door.ts';
import { toldHandle } from '../truth/formed.ts';
import { ownLinesFrom, standing } from '../truth/now.ts';
import { deleteToldLines } from '../truth/sweep.ts';
import { logYou, YOU } from '../you.ts';

/** One Open Brain row, as much of it as Uuli reads. */
export interface ObThought {
  id: string;
  content: string;
  created_at: string;
}

/** The start of every import's logged event id: a claim resting on one was imported. */
const IMPORT = 'you:import:';

/** A thought brought in from another second brain, such as Open Brain. */
export const imported = (c: Pick<Claim, 'evidence'>): boolean =>
  c.evidence.some((e) => e.startsWith(IMPORT));

/** The passages' source and kind: Forget and "Remove what was imported" find them by it. */
export const OB_SOURCE = 'open-brain';

// Serialise imports and removal, including while an HTTP stream is active.
let active = false;
export function beginImportChange() {
  if (active) return null;
  active = true;
  return () => {
    active = false;
  };
}

export interface Imported {
  found: number;
  imported: number;
  already: number;
  updated: number;
  kept: number;
  deleted: number;
  conflicts: Conflict[];
  empty: number;
  held: Record<string, number>;
}

// Only fingerprints are kept for comparison. A conflict's words travel to the local
// review screen for this import and are never saved as a second active memory.
export type Conflict = { key: string; local: string; incoming: string; at: string };
type Link = {
  independent: boolean;
  key: string;
  claim_id: ClaimId | null;
  base: string | null;
  pending: string | null;
};
type Entry = { key: string; text: string; at: string; hash: string; handle: string };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const words = (c: Claim) => c.words ?? c.text;
const live = (c: Claim) => c.status === 'standing' || c.status === 'contested';
const reviewId = (c: Claim, e: Entry) =>
  digest(JSON.stringify([c.id, words(c), e.key, e.hash, e.at]));
const stale = () => new Error('Open Brain thought changed during import');

async function links(tx: Tx, keys: string[]) {
  const { rows } = await tx.query<Link>('select * from open_brain_rows where key=any($1)', [keys]);
  return new Map(rows.map((r) => [r.key, r]));
}

// Identical thoughts can share a memory. If one later changes, leave the others intact.
async function attach(tx: Tx, items: Entry[], id: ClaimId, independent = false) {
  if (!items.length) return;
  await tx.query(
    `insert into open_brain_rows (key,claim_id,base,independent)
     select k,$1,h,$4 from unnest($2::text[],$3::text[]) as t(k,h)`,
    [id, items.map((i) => i.key), items.map((i) => i.hash), independent]
  );
}

// Checking the link inside the same transaction prevents a concurrent local edit
// from being lost while embeddings are being computed.
async function relink(tx: Tx, link: Link, e: Entry, id: ClaimId, independent = false) {
  const { rows } = await tx.query(
    `update open_brain_rows set claim_id=$1, base=$2, pending=null, independent=$7
     where key=$3 and claim_id=$4 and base is not distinct from $5
       and pending is not distinct from $6 returning key`,
    [id, e.hash, e.key, link.claim_id, link.base, link.pending, independent]
  );
  if (!rows.length) throw stale();
}

async function write(
  items: Entry[],
  vector: number[],
  prior?: { link: Link; claim: Claim; shared: boolean }
) {
  const e = items[0];
  const logged = await logYou('import', { words: e.text, from: OB_SOURCE });
  if (!logged.id) throw new Error('Could not save a thought.');
  const claim = {
    subject: 'self' as const,
    text: e.text,
    words: e.text,
    wordsBy: 'you' as const,
    source: 'you' as const,
    force: 'settles' as const,
    bound: 'sure' as const,
    handle: e.handle,
    evidence: [logged.id as EventId],
    receipts: [{ source: 'Open Brain', detail: 'Open Brain thought' }],
    saidAt: e.at,
    validFrom: e.at,
    origin: OB_SOURCE
  };
  const op =
    prior && !prior.shared
      ? { op: 'supersede' as const, target: prior.claim.id, claim }
      : { op: 'add' as const, claim };
  try {
    await apply('import', [op], {
      also: async (tx, [added]) => {
        if (prior) await relink(tx, prior.link, e, added.id);
        else await attach(tx, items, added.id);
        const id = 'ob:' + added.id;
        await writePassages(tx, [
          {
            id,
            source: OB_SOURCE,
            kind: 'thought',
            item: id,
            title: 'Open Brain thought',
            text: e.text,
            at: e.at,
            from_me: true,
            embedding: vector
          }
        ]);
      }
    });
  } catch (error) {
    await (await memory()).deleteEvents([logged.id]);
    throw error;
  }
}

async function saveRemote(e: Entry, link: Link, c: Claim) {
  const mem = await memory();
  const { rows } = await mem.db.query(
    'select 1 from open_brain_rows where claim_id=$1 and key<>$2 limit 1',
    [c.id, e.key]
  );
  const match = (await standing({ handles: [e.handle], sources: ['you'] })).find(
    (other) => other.id !== c.id && words(other) === e.text
  );
  if (match) {
    const move = (tx: Tx) => relink(tx, link, e, match.id, match.origin !== OB_SOURCE);
    if (rows.length || link.independent) await move(mem.db);
    else await apply('import', [{ op: 'retire', target: c.id }], { also: move });
    return;
  }
  const [vector] = await embed([e.text]);
  await write([e], vector, { link, claim: c, shared: !!rows.length || link.independent });
}

// Compare the current claim and the incoming row with the version last accepted from Supabase.
// Never compare timestamps. created_at is the thought's original date, not its edit date.
async function revisit(out: Imported, e: Entry, link: Link, c: Claim | undefined) {
  const mem = await memory();
  if (!c || !live(c)) {
    out.deleted++;
    return;
  }
  const local = digest(words(c));
  if (e.hash === local || e.hash === link.base) {
    if ((e.hash === local && e.hash !== link.base) || link.pending)
      await mem.db.query(
        'update open_brain_rows set base=$1,pending=null where key=$2 and claim_id=$3',
        [e.hash, e.key, c.id]
      );
    if (e.hash === local) out.already++;
    else out.kept++;
    return;
  }
  if (
    local !== link.base ||
    c.status !== 'standing' ||
    (c.origin === OB_SOURCE && c.evidence.some((id) => !id.startsWith(IMPORT))) ||
    link.independent
  ) {
    if ((await judge(YOU, { words: words(c) })).action === 'drop') {
      out.kept++;
      return;
    }
    await mem.db.query('update open_brain_rows set pending=$1 where key=$2 and claim_id=$3', [
      reviewId(c, e),
      e.key,
      c.id
    ]);
    out.conflicts.push({ key: e.key, local: words(c), incoming: e.text, at: e.at });
    return;
  }
  await saveRemote(e, link, c);
  out.updated++;
}

export async function resolveConflict(
  key: string,
  incoming: string,
  at: string,
  choice: 'local' | 'remote'
) {
  const mem = await memory();
  const link = (await links(mem.db, [key])).get(key);
  if (!link?.claim_id || !link.pending) return false;
  const [c] = await standing({ ids: [link.claim_id], sources: ['you'] });
  const e = { key, text: incoming, at, hash: digest(incoming), handle: toldHandle(incoming) };
  if (!c || reviewId(c, e) !== link.pending) return false;
  if (choice === 'local') {
    const { rows } = await mem.db.query(
      'update open_brain_rows set base=$1,pending=null where key=$2 and pending=$3 and claim_id=$4 returning key',
      [e.hash, key, link.pending, c.id]
    );
    return !!rows.length;
  }
  if ((await judge(YOU, { words: incoming })).action === 'drop') return false;
  await saveRemote(e, link, c);
  return true;
}

export async function importOpenBrain(
  rows: ObThought[],
  signal?: AbortSignal,
  project = 'backup'
): Promise<Imported> {
  const mem = await memory();
  const out: Imported = {
    found: rows.length,
    imported: 0,
    already: 0,
    empty: 0,
    held: {},
    updated: 0,
    kept: 0,
    deleted: 0,
    conflicts: []
  };
  const items = rows.map((row) => ({
    key: digest(project + ':' + row.id),
    legacy: 'legacy:' + row.id,
    text: row.content,
    hash: digest(row.content),
    handle: toldHandle(row.content),
    at: new Date(row.created_at).toISOString()
  }));
  const known = await links(
    mem.db,
    items.flatMap((e) => [e.key, e.legacy])
  );
  const ids = [...known.values()].flatMap((l) => (l.claim_id ? [l.claim_id] : []));
  const current = new Map((ids.length ? await mem.claims({ ids }) : []).map((c) => [c.id, c]));
  const fresh = new Map<string, Entry[]>();
  const changes: { item: Entry; link: Link }[] = [];
  for (const item of items) {
    signal?.throwIfAborted();
    if (!item.text.trim()) {
      out.empty++;
      continue;
    }
    let link = known.get(item.key);
    if (!link && known.has(item.legacy)) {
      const old = known.get(item.legacy)!;
      await mem.db.query('update open_brain_rows set key=$1 where key=$2', [item.key, item.legacy]);
      link = { ...old, key: item.key };
    }
    if (link && !link.claim_id) {
      out.deleted++;
      continue;
    }
    if (link?.base === item.hash && !link.pending && link.claim_id) {
      const local = current.get(link.claim_id);
      if (!local || !live(local)) out.deleted++;
      else if (words(local) === item.text) out.already++;
      else out.kept++;
      continue;
    }
    if (!link && fresh.has(item.hash)) {
      fresh.get(item.hash)!.push(item);
      continue;
    }
    const d = await judge(YOU, { words: item.text });
    if (d.action === 'drop') {
      const k = d.category ?? 'custom';
      out.held[k] = (out.held[k] ?? 0) + 1;
      continue;
    }
    if (link) changes.push({ item, link });
    else fresh.set(item.hash, [item]);
  }
  const groups = [...fresh.values()];
  const seen = new Map(
    (groups.length
      ? await standing({ handles: groups.map((g) => g[0].handle), sources: ['you'] })
      : []
    ).map((c) => [digest(words(c)), c])
  );
  const todo: Entry[][] = [];
  for (const group of groups) {
    const existing = seen.get(group[0].hash);
    out.already += group.length - 1;
    if (existing) {
      await attach(mem.db, group, existing.id, existing.origin !== OB_SOURCE);
      out.already++;
    } else todo.push(group);
  }
  for (let i = 0; i < todo.length; i += 64) {
    signal?.throwIfAborted();
    const batch = todo.slice(i, i + 64);
    const vectors = await embed(batch.map((g) => g[0].text));
    for (const [n, group] of batch.entries()) {
      signal?.throwIfAborted();
      await write(group, vectors[n]);
      out.imported++;
    }
  }
  for (const { item, link } of changes) {
    signal?.throwIfAborted();
    await revisit(out, item, link, current.get(link.claim_id!));
  }
  return out;
}

const thoughts = (cs: Claim[]) => cs.filter((c) => c.origin === OB_SOURCE && live(c)).length;

/** Bulk removal starts a new import history. An individual deletion keeps its row marker. */
export async function removeOpenBrain(): Promise<number> {
  const mem = await memory();
  const lines = await ownLinesFrom(IMPORT);
  const count = thoughts(lines);
  // Keep the markers for individually deleted rows even after removing the rest.
  await mem.db.query('delete from open_brain_rows where claim_id is not null');
  const events = await deleteToldLines(
    [],
    lines.filter((c) => c.origin === OB_SOURCE).map((c) => c.id)
  );
  await mem.deleteEvents(events.filter((id) => id.startsWith(IMPORT)));
  await mem.deletePassages({ source: OB_SOURCE });
  await logYou('remove-import', { from: OB_SOURCE, count: String(count) });
  return count;
}

export async function importedCount(): Promise<number> {
  return thoughts(await ownLinesFrom(IMPORT));
}
