// Claims in the order of their meaning's distance to a question, for a prompt's budget. A claim's
// vector is made from its text the first time it is read this way and kept on its row, so a chat
// embeds only what is new. A vector is no fact: it never changes what stands.
import type { Claim, ClaimId } from '@uuli/contract';
import { breathe, memory } from '@uuli/memory';
import { embed, embedderName } from '@uuli/models';
import { timeRead } from '../timing.ts';

// The database returns the full vector for each hit. Keep decoding bounded, and save new
// vectors often enough that a timed-out search leaves progress even with the model cache off.
const READ_BATCH = 256;
const SAVE_BATCH = 64;

/** Each claim's vector, embedding and keeping those that have none. */
export async function claimVectors(
  claims: readonly Claim[],
  signal?: AbortSignal
): Promise<Map<ClaimId, number[]>> {
  signal?.throwIfAborted();
  const out = new Map<ClaimId, number[]>();
  if (!claims.length) return out;
  const mem = await memory();
  const model = embedderName();
  for (let i = 0; i < claims.length; i += READ_BATCH) {
    signal?.throwIfAborted();
    const { rows } = await mem.db.query<{ id: string; v: string }>(
      `select id, embedding::text as v from claims where id = any($1) and embedding is not null`,
      [claims.slice(i, i + READ_BATCH).map((c) => c.id)]
    );
    signal?.throwIfAborted();
    for (const row of rows) out.set(row.id as ClaimId, JSON.parse(row.v) as number[]);
    await breathe();
  }
  const missing = claims.filter((c) => !out.has(c.id));
  for (let i = 0; i < missing.length; i += SAVE_BATCH) {
    signal?.throwIfAborted();
    if (model !== embedderName()) break;
    const batch = missing.slice(i, i + SAVE_BATCH);
    const vectors = await embed(
      batch.map((c) => c.text),
      { signal }
    ).catch((e: unknown) => {
      signal?.throwIfAborted();
      console.error('uuli: could not embed claims for recall', e);
      return null;
    });
    signal?.throwIfAborted();
    if (!vectors || model !== embedderName()) break;
    const ready = batch.flatMap(({ id, text }, j) =>
      vectors[j]?.length ? [{ id, text, vector: vectors[j] }] : []
    );
    if (!ready.length) continue;
    for (const { id, vector } of ready) out.set(id, vector);
    // A reword or a Forget during inference must win over the old vector.
    await mem.db
      .query(
        `update claims as c set embedding = v.e::vector
         from unnest($1::text[], $2::text[], $3::text[]) as v(id, words, e)
         where c.id = v.id and c.text = v.words and c.embedding is null`,
        [
          ready.map((c) => c.id),
          ready.map((c) => c.text),
          ready.map((c) => JSON.stringify(c.vector))
        ]
      )
      .catch(() => {});
    await breathe();
  }
  signal?.throwIfAborted();
  return out;
}

/** A page of claims that have a vector, by id after `after`: what a model switch reads again. */
export async function embeddedClaims(
  after: string,
  limit: number
): Promise<{ id: string; text: string }[]> {
  const r = await (
    await memory()
  ).db.query<{ id: string; text: string }>(
    `select id, text from claims where embedding is not null and id > $1 order by id limit $2`,
    [after, limit]
  );
  return r.rows;
}

const cosine = (a: number[], b: number[]): number => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/**
 * The claims nearest `qvec` first, each with its score and vector; with no question, newest said
 * first. Ties keep the order given.
 */
export async function nearestClaims(
  claims: readonly Claim[],
  qvec: number[] | null,
  signal?: AbortSignal
): Promise<{ claim: Claim; score: number; vector: number[] | null }[]> {
  const vectors = qvec
    ? await timeRead('recall.claims', () => claimVectors(claims, signal))
    : new Map<ClaimId, number[]>();
  signal?.throwIfAborted();
  const scored = claims.map((claim, i) => {
    const vector = vectors.get(claim.id) ?? null;
    return { claim, i, vector, score: qvec && vector ? cosine(qvec, vector) : -Infinity };
  });
  scored.sort(
    (a, b) => b.score - a.score || b.claim.saidAt.localeCompare(a.claim.saidAt) || a.i - b.i
  );
  return scored.map(({ claim, score, vector }) => ({ claim, score, vector }));
}
