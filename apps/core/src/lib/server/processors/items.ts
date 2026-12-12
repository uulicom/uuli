// The items projection: the latest scan event for each item becomes its node. Whether a node or
// topic is hidden is worked out from the secrets check as it is now. A rule of the user's own hides
// nothing: it is a topic their AI applies to what it writes for someone
// (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
import {
  BUCKETS,
  SOURCE_KINDS,
  type BucketSlug,
  type Guardrail,
  type RawItem
} from '@uuli/contract';
import { decide, decideText, fingerprint, registrableDomain, rulesFor } from '@uuli/funnel';
import { memory, type Memory, type NodeInput, type NodeRow, type SnapshotRow } from '@uuli/memory';
import { embed } from '@uuli/models';
import { purgeNeverStoredLearned } from '../learned.ts';
import { purgeNamedFindings } from '../truth/findings.ts';
import { bucketPrototypes, chooseBucket } from '../understand.ts';

type LiveRow = SnapshotRow & { item: RawItem };

/** Every scanned item the log holds that its source has not since reported gone. */
async function liveItems(mem: Memory): Promise<LiveRow[]> {
  return (await mem.snapshot([...SOURCE_KINDS])).filter(
    (r): r is LiveRow => !r.gone && r.item !== null
  );
}

/** The setting where items caught by meaning were kept before 9 Dec 2026, cleared by `applyRules`. */
const CAUGHT = 'never-stored-by-meaning';

/** The live items that may have a node: none the secrets check drops. */
async function judgedItems(mem: Memory, rules: Guardrail[]): Promise<{ live: LiveRow[] }> {
  return { live: (await liveItems(mem)).filter((r) => decide(r.item, rules).action !== 'drop') };
}

type HiddenRow = { id: string; hidden: boolean; category: string | null };

/** Judges every topic node: the secrets check by its words hides it. */
async function judgedTopics(mem: Memory, guardrails: Guardrail[]): Promise<HiddenRow[]> {
  const say = rulesFor('say', guardrails);
  return (await mem.nodes({ type: 'topic', includeHidden: true })).map((t) => {
    // A topic's keywords are run-together words by nature, so each is judged as a token.
    const d = decideText({ text: t.label, tokens: t.tokens }, say);
    const category = d.action !== 'keep' ? (d.category ?? 'credentials') : null;
    return { id: t.id, hidden: category !== null, category };
  });
}

/**
 * Works out `hidden` and `category` for every item and topic node from the secrets check as it is
 * now, then purges learned lines and the reveal's, Mirror's and topics' findings it names. Runs
 * after the projection and after the check's switch changes. Returns how many lines went.
 */
export async function applyRules(): Promise<{ removedLines: number }> {
  const mem = await memory();
  const guardrails = await mem.guardrails();
  const rules = rulesFor('scan', guardrails);
  const { live } = await judgedItems(mem, rules);
  const liveIds = new Set(live.map((r) => r.itemId));
  const stored = await mem.nodes({ type: 'item', includeHidden: true });
  await mem.deleteNodes(stored.map((n) => n.id).filter((id) => !liveIds.has(id)));
  const rows: HiddenRow[] = live.map((r) => {
    const d = decide(r.item, rules);
    return { id: r.itemId, hidden: d.action === 'hide', category: d.category ?? null };
  });
  await mem.setHidden([...rows, ...(await judgedTopics(mem, guardrails))]);
  // Only what is shown links to its bucket, so a newly hidden item leaves the map at once.
  await mem.clearEdges(['in-bucket'], 'item');
  await mem.db.query(
    `insert into edges (src, dst, kind, weight)
     select id, 'b:' || bucket, 'in-bucket', 1 from nodes
     where type = 'item' and not hidden and bucket is not null
     on conflict do nothing`
  );
  await mem.setSetting(CAUGHT, {});
  // Learned lines first, so a line is counted once.
  let removedLines = await purgeNeverStoredLearned();
  removedLines += await purgeNamedFindings();
  return { removedLines };
}

/** The bucket nodes every item and thing links to. */
async function bucketNodes(): Promise<NodeInput[]> {
  const vectors = await embed(BUCKETS.map((b) => `${b.name}: ${b.about}`));
  return BUCKETS.map((b, i) => ({
    id: `b:${b.slug}`,
    type: 'bucket',
    label: b.name,
    text: b.about,
    bucket: b.slug,
    weight: 0,
    embedding: vectors[i]
  }));
}

/**
 * Makes the item nodes match the log (embedding only new or changed items), then `applyRules`.
 * An item the secrets check drops gets no node. Returns the items shown and how many changed.
 * `onCompared` fires before any embedding. `now` is unused, kept for the step signature.
 */
export async function projectItems(opts: {
  now: Date;
  onCompared?(): void;
}): Promise<{ visible: RawItem[]; changed: number }> {
  const mem = await memory();
  const { live } = await judgedItems(mem, rulesFor('scan', await mem.guardrails()));
  const stored = new Map(
    (await mem.nodes({ type: 'item', includeHidden: true })).map((n) => [n.id, n])
  );
  const changed = live.filter((r) => stored.get(r.itemId)?.fingerprint !== fingerprint(r.item));
  opts.onCompared?.();
  const vectors = await embed(changed.map((r) => `${r.item.label}. ${r.item.text}`));
  const vectorOf = new Map(changed.map((r, i) => [r.itemId, vectors[i]]));
  const protos = await bucketPrototypes();
  const overrides = (await mem.getSetting<Record<string, BucketSlug>>('bucket-overrides')) ?? {};

  const nodes: NodeInput[] = live.map(({ itemId, item }) => {
    const v = vectorOf.get(itemId);
    const prev = stored.get(itemId);
    // An unchanged item keeps its stored bucket unless the AI has since chosen one for it.
    const keepBucket = !v && prev?.bucket && !overrides[itemId];
    return {
      id: itemId,
      type: 'item',
      source: item.source,
      kind: item.kind,
      key: item.key,
      label: item.label,
      text: item.text,
      bucket: keepBucket ? prev.bucket : chooseBucket(item, v ?? null, protos, overrides[itemId]),
      weight: item.weight,
      at: item.at ?? null,
      facts: item.facts ?? {},
      tokens: item.tokens ?? [],
      fingerprint: fingerprint(item),
      // Hidden until `applyRules` below says otherwise, so a new item is never shown unguarded.
      hidden: prev?.hidden ?? true,
      category: prev?.category ?? null,
      // Left out for an unchanged item, which keeps its stored vector.
      embedding: v
    };
  });
  await mem.upsertNodes([...(await bucketNodes()), ...nodes]);
  await applyRules();

  const shown = new Set((await mem.nodes({ type: 'item' })).map((n) => n.id));
  return {
    visible: live.filter((r) => shown.has(r.itemId)).map((r) => r.item),
    changed: changed.length
  };
}
