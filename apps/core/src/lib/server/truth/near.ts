// Claims in the order of their meaning's distance to a question, for a prompt's budget. A claim's
// vector is made from its text the first time it is read this way and kept on its row, so a chat
// embeds only what is new. A vector is no fact: it never changes what stands.
import type { Claim, ClaimId } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { embed } from '@uuli/models';

/** Each claim's vector, embedding and keeping those that have none. */
export async function claimVectors(claims: readonly Claim[]): Promise<Map<ClaimId, number[]>> {
  const out = new Map<ClaimId, number[]>();
  if (!claims.length) return out;
  const mem = await memory();
  const r = await mem.db.query<{ id: string; v: string }>(
    `select id, embedding::text as v from claims where id = any($1) and embedding is not null`,
    [claims.map((c) => c.id)]
  );
  for (const row of r.rows) out.set(row.id as ClaimId, JSON.parse(row.v) as number[]);
  const missing = claims.filter((c) => !out.has(c.id));
  if (!missing.length) return out;
  const vectors = await embed(missing.map((c) => c.text)).catch((e: unknown) => {
    console.error('uuli: could not embed claims for recall', e);
    return null;
  });
  if (!vectors) return out;
  for (const [i, c] of missing.entries()) {
    const v = vectors[i];
    if (!v?.length) continue;
    out.set(c.id, v);
    await mem.db
      .query(`update claims set embedding = $2::vector where id = $1 and embedding is null`, [
        c.id,
        JSON.stringify(v)
      ])
      .catch(() => {});
  }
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
  qvec: number[] | null
): Promise<{ claim: Claim; score: number; vector: number[] | null }[]> {
  const vectors = qvec ? await claimVectors(claims) : new Map<ClaimId, number[]>();
  const scored = claims.map((claim, i) => {
    const vector = vectors.get(claim.id) ?? null;
    return { claim, i, vector, score: qvec && vector ? cosine(qvec, vector) : -Infinity };
  });
  scored.sort(
    (a, b) => b.score - a.score || b.claim.saidAt.localeCompare(a.claim.saidAt) || a.i - b.i
  );
  return scored.map(({ claim, score, vector }) => ({ claim, score, vector }));
}
