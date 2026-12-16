// The full text Uuli keeps: passages from documents, pages, searches, commits,
// prompts, messages and imports, each guarded before it lands, found by meaning once embedded
// and by words before that.
import { onScale } from '@uuli/models/scale';
import type { Db, Tx } from './db.ts';
import { vec } from './schema.ts';

export interface PassageInput {
  id: string;
  source: string;
  kind: string;
  item: string;
  title?: string | null;
  text: string;
  at?: string | null;
  from_me?: boolean | null;
  who?: string | null;
  conversation?: string | null;
  app?: string | null;
  /** A page's full address. */
  url?: string | null;
  embedding?: number[] | null;
}

export interface PassageRow {
  id: string;
  source: string;
  kind: string;
  item: string;
  title: string | null;
  text: string;
  at: Date | null;
  from_me: boolean | null;
  who: string | null;
  conversation: string | null;
  app: string | null;
  url: string | null;
}

export type PassageHit = PassageRow & { score: number };

const COLUMNS = `id, source, kind, item, title, text, at, from_me, who, conversation, app, url`;

/** Postgres text holds no null byte; a document or a message can carry one, so it goes. */
const NUL = /\u0000/g;
const clean = (s: string | null | undefined): string | null =>
  s == null ? null : s.replace(NUL, '');

/**
 * Writes passages in one transaction. A passage whose text did not change keeps its vector; one
 * whose text changed loses it unless a new one is given, so it is embedded again.
 */
export async function upsertPassages(db: Db, rows: PassageInput[]): Promise<void> {
  // In transactions of a few hundred, so a request waiting on the database gets a turn between.
  for (let i = 0; i < rows.length; i += WRITE_CHUNK)
    await upsertChunk(db, rows.slice(i, i + WRITE_CHUNK));
}

/** How many passages one transaction writes. */
const WRITE_CHUNK = 300;

async function upsertChunk(db: Db, rows: PassageInput[]): Promise<void> {
  if (!rows.length) return;
  await db.transaction((tx) => writePassages(tx, rows));
}

export async function writePassages(tx: Tx, rows: PassageInput[]) {
  for (const r of rows) {
    const text = clean(r.text);
    if (!text) continue;
    await tx.query(
      `insert into passages (id, source, kind, item, title, text, at, from_me, who, conversation, app, url, embedding)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::vector)
         on conflict (id) do update set source = excluded.source, kind = excluded.kind,
           item = excluded.item, title = excluded.title, text = excluded.text, at = excluded.at,
           from_me = excluded.from_me, who = excluded.who, conversation = excluded.conversation,
           app = excluded.app, url = excluded.url,
           embedding = case when excluded.embedding is not null then excluded.embedding
                            when passages.text = excluded.text then passages.embedding
                            else null end`,
      [
        r.id,
        r.source,
        r.kind,
        r.item,
        clean(r.title),
        text,
        r.at ?? null,
        r.from_me ?? null,
        clean(r.who),
        clean(r.conversation),
        clean(r.app),
        clean(r.url),
        r.embedding ? vec(r.embedding) : null
      ]
    );
  }
}

/**
 * Replaces one source's passages for a set of items: every passage of those items not in `keep`
 * goes. Returns how many went.
 */
export async function prunePassages(db: Db, items: string[], keep: string[]): Promise<number> {
  if (!items.length) return 0;
  const r = await db.query(`delete from passages where item = any($1) and not (id = any($2))`, [
    items,
    keep
  ]);
  return r.affectedRows ?? 0;
}

/** Deletes passages by item, by source and kind, or every one whose id starts with a prefix. */
export async function deletePassages(
  db: Db,
  by: { items?: string[]; source?: string; kinds?: string[]; prefix?: string; ids?: string[] }
): Promise<number> {
  let n = 0;
  if (by.ids?.length)
    n += (await db.query(`delete from passages where id = any($1)`, [by.ids])).affectedRows ?? 0;
  if (by.items?.length)
    n +=
      (await db.query(`delete from passages where item = any($1)`, [by.items])).affectedRows ?? 0;
  if (by.source)
    n +=
      (
        await db.query(
          `delete from passages where source = $1 and ($2::text[] is null or kind = any($2))`,
          [by.source, by.kinds ?? null]
        )
      ).affectedRows ?? 0;
  if (by.prefix)
    n +=
      (await db.query(`delete from passages where starts_with(id, $1)`, [by.prefix]))
        .affectedRows ?? 0;
  return n;
}

/** The items a source and kind hold passages for. */
export async function passageItems(db: Db, source: string, kinds: string[]): Promise<string[]> {
  const r = await db.query<{ item: string }>(
    `select distinct item from passages where source = $1 and kind = any($2)`,
    [source, kinds]
  );
  return r.rows.map((x) => x.item);
}

/** Passages closest in meaning, at or above `min`. */
export async function searchPassages(
  db: Db,
  embedding: number[],
  opts: { limit?: number; min?: number; kinds?: string[] } = {}
): Promise<PassageHit[]> {
  const r = await db.query<PassageHit>(
    `select ${COLUMNS}, 1 - (embedding <=> $1::vector) as score from passages
     where embedding is not null and ($3::text[] is null or kind = any($3))
     order by embedding <=> $1::vector limit $2`,
    [vec(embedding), opts.limit ?? 12, opts.kinds ?? null]
  );
  // On the English model's scale, whichever model read them (`@uuli/models/scale`).
  return r.rows
    .map((x) => ({ ...x, score: onScale(x.score) }))
    .filter((x) => x.score >= (opts.min ?? 0));
}

/** Passages that hold the words of `query`, best first: a score from 0 to 1, rank normalised. */
export async function matchPassages(
  db: Db,
  query: string,
  opts: { limit?: number; kinds?: string[] } = {}
): Promise<PassageHit[]> {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  if (!words.length) return [];
  const r = await db.query<PassageHit>(
    `select ${COLUMNS}, ts_rank(tsv, q, 1) as score
     from passages, to_tsquery('english', $1) q
     where tsv @@ q and ($3::text[] is null or kind = any($3))
     order by score desc, at desc nulls last limit $2`,
    [words.map((w) => `${w.replace(/'/g, '')}:*`).join(' | '), opts.limit ?? 12, opts.kinds ?? null]
  );
  return r.rows;
}

/** One item's passages in order. */
export async function itemPassages(db: Db, item: string): Promise<PassageRow[]> {
  const r = await db.query<PassageRow>(
    `select ${COLUMNS} from passages where item = $1 order by id`,
    [item]
  );
  return r.rows;
}

/** One passage by id. */
export async function passage(db: Db, id: string): Promise<PassageRow | null> {
  const r = await db.query<PassageRow>(`select ${COLUMNS} from passages where id = $1`, [id]);
  return r.rows[0] ?? null;
}

/** Passages with no vector yet, newest first. */
export async function unembeddedPassages(
  db: Db,
  limit: number
): Promise<{ id: string; title: string | null; text: string }[]> {
  const r = await db.query<{ id: string; title: string | null; text: string }>(
    `select id, title, text from passages where embedding is null
     order by at desc nulls last, id limit $1`,
    [limit]
  );
  return r.rows;
}

/** Stores vectors for passages, in one transaction. */
export async function setPassageVectors(
  db: Db,
  rows: { id: string; embedding: number[] }[]
): Promise<void> {
  if (!rows.length) return;
  await db.transaction(async (tx) => {
    for (const r of rows)
      await tx.query(`update passages set embedding = $2::vector where id = $1`, [
        r.id,
        vec(r.embedding)
      ]);
  });
}

/** How many passages, by source and kind, and how many are embedded. */
export async function passageCounts(
  db: Db
): Promise<{ source: string; kind: string; n: number; embedded: number }[]> {
  const r = await db.query<{ source: string; kind: string; n: number; embedded: number }>(
    `select source, kind, count(*)::int as n, count(embedding)::int as embedded
     from passages group by source, kind order by source, kind`
  );
  return r.rows;
}

/** Newest passages of the given kinds, optionally only the user's own or only others'. */
export async function recentPassages(
  db: Db,
  opts: { kinds?: string[]; fromMe?: boolean; who?: string; limit?: number; items?: string[] }
): Promise<PassageRow[]> {
  const r = await db.query<PassageRow>(
    `select ${COLUMNS} from passages
     where ($1::text[] is null or kind = any($1))
       and ($2::boolean is null or coalesce(from_me, false) = $2)
       and ($3::text is null or who = $3)
       and ($5::text[] is null or item = any($5))
     order by at desc nulls last, id limit $4`,
    [
      opts.kinds ?? null,
      opts.fromMe ?? null,
      opts.who ?? null,
      opts.limit ?? 20,
      opts.items ?? null
    ]
  );
  return r.rows;
}
