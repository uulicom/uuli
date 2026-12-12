// Naming topics: the AI gives each topic a name a person
// would say, and a bucket. The summary-based reveal names them in its own answer; since the fast
// reveal wrote none, the buckets call names them (`life/suggest.ts`).
import { BUCKETS, type BucketSlug } from '@uuli/contract';
import { memory } from '@uuli/memory';

/** The AI named the topics: their labels and buckets change, and their edges follow. */
export async function nameTopics(
  named: { id: string; name: string; bucket: BucketSlug }[]
): Promise<void> {
  const mem = await memory();
  const valid = new Set(BUCKETS.map((b) => b.slug as string));
  for (const n of named) {
    if (!valid.has(n.bucket) || !n.name.trim()) continue;
    await mem.db.query(
      `update nodes set label = $2, bucket = $3, facts = facts - 'unnamed' where id = $1 and type = 'topic'`,
      [`t:${n.id}`, n.name.trim().slice(0, 80), n.bucket]
    );
    await mem.db.query(`delete from edges where src = $1 and kind = 'in-bucket'`, [`t:${n.id}`]);
    await mem.db.query(
      `insert into edges (src, dst, kind, weight) select id, 'b:' || bucket, 'in-bucket', 1
       from nodes where id = $1 on conflict do nothing`,
      [`t:${n.id}`]
    );
  }
}
