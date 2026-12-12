/**
 * The parts of their life on the reveal's summary card: each bucket's mark, name and
 * a few things it holds, a bucket that sits inside another right under it.
 */
export interface RevealBuckets {
  /** Their AI is still naming them. */
  naming: boolean;
  items: { name: string; kind: string; holds: string[]; inside?: boolean }[];
}

interface ApiBucket {
  id?: string;
  name: string;
  kind: string;
  status: string;
  parent?: string;
  members: { kind: string; label: string }[];
}

/** A topic still called by its keywords ("google, cloudflare, apis") is not shown by name. */
const keywordsOnly = (label: string) => /,\s/.test(label);

/** The card's rows from `/api/buckets`: not those marked not a bucket, four things each. */
export function revealBuckets(j: { buckets: ApiBucket[]; naming: boolean }): RevealBuckets {
  const live = j.buckets.filter((b) => b.status !== 'dropped');
  const top = (b: ApiBucket) => !live.some((p) => p.id !== undefined && p.id === b.parent);
  const under = (b: ApiBucket): ApiBucket[] =>
    b.id === undefined
      ? []
      : live.filter((c) => c.parent === b.id).flatMap((c) => [c, ...under(c)]);
  const row = (b: ApiBucket, inside: boolean) => ({
    name: b.name,
    kind: b.kind,
    ...(inside ? { inside } : {}),
    holds: b.members
      .filter((m) => ['project', 'repo', 'workspace', 'person', 'chat'].includes(m.kind))
      .filter((m) => !keywordsOnly(m.label))
      .map((m) => m.label)
      .filter((l, i, all) => all.findIndex((x) => x.toLowerCase() === l.toLowerCase()) === i)
      .slice(0, 4)
  });
  return {
    naming: j.naming,
    items: live.filter(top).flatMap((b) => [row(b, false), ...under(b).map((c) => row(c, true))])
  };
}
