import { vec } from './schema.ts';
// Find search over the day's moments: each moment's meaning vector (cleared and rewritten when
// its title changes) and the moments nearest a question. The caller passes its database handle.
import { onScale } from '@uuli/models/scale';
import type { Db } from './db.ts';
import { prepareBatch } from './prepare-batch.ts';

/** A moment with no vector yet: the words its vector is made from. */
export interface UnembeddedMoment {
  id: string;
  title: string;
  detail: string | null;
}

/**
 * The words a moment's vector is made from, and so the words a stored vector stands for when a
 * rule is checked against it: its title, then its detail.
 */
export const momentText = (m: { title: string; detail: string | null }): string =>
  `${m.title}\n${m.detail ?? ''}`.trim();

/** Every moment with no vector yet, oldest first. */
export async function unembeddedMoments(db: Db): Promise<UnembeddedMoment[]> {
  const r = await db.query<UnembeddedMoment>(
    `select id, title, detail from moments where embedding is null order by at, id`
  );
  return r.rows;
}

/** Writes each moment's vector, in one step. A moment deleted meanwhile is passed by. */
export async function setMomentEmbeddings(
  db: Db,
  rows: { id: string; embedding: number[] }[]
): Promise<void> {
  for (let i = 0; i < rows.length; i += 512) {
    const page = rows.slice(i, i + 512);
    const ready = await prepareBatch({ vectors: page.map((r) => r.embedding) });
    for (let start = 0; start < page.length; start += 32) {
      await db.transaction(async (tx) => {
        for (let j = start; j < Math.min(start + 32, page.length); j++)
          await tx.query('update moments set embedding = $2::vector where id = $1', [
            page[j].id,
            ready[j]
          ]);
      });
    }
  }
}

/** A moment a find search brought back, with its stored vector and how near it is (1 is the same). */
export interface FoundMoment {
  id: string;
  at: Date;
  source: string;
  app: string | null;
  kind: string;
  title: string;
  detail: string | null;
  who: string | null;
  conversation: string | null;
  from_me: boolean;
  minutes: number | null;
  embedding: number[];
  score: number;
}

/**
 * The moments nearest `vector` in meaning, the nearest first, at most `limit`, none after
 * `before`: a day asked about in the past never finds what came later. Scores are on the
 * English model's scale (`onScale`).
 */
export async function searchMoments(
  db: Db,
  vector: number[],
  opts: { limit: number; before: Date }
): Promise<FoundMoment[]> {
  const r = await db.query<Omit<FoundMoment, 'embedding'> & { embedding: string }>(
    `select id, at, source, app, kind, title, detail, who, conversation, from_me, minutes,
            embedding::text as embedding, 1 - (embedding <=> $1::vector) as score
     from moments where embedding is not null and at <= $2
     order by embedding <=> $1::vector limit $3`,
    [vec(vector), opts.before.toISOString(), opts.limit]
  );
  return r.rows.map((m) => ({
    ...m,
    score: onScale(m.score),
    embedding: JSON.parse(m.embedding) as number[]
  }));
}
