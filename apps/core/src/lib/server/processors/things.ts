// The things projection: the projects, tools and topic words the visible items share, worked out
// again each scan. A thing no item names leaves memory; people a processor wrote stay.
import { basename } from 'node:path';
import type { BucketSlug, RawItem, ThingKind } from '@uuli/contract';
import { memory, slug, type NodeInput } from '@uuli/memory';
import { embed } from '@uuli/models';
import { COMMON, entityEdges, findEntities, type EntityPlan } from '../understand.ts';
import { fileWord, gluedName, plainWord, readDictionary, thingName } from './plain-words.ts';

/** A word that never names a thing: the user's own name and the home folder scanned. */
function ignoredWords(visible: { item: RawItem }[], home: string): Set<string> {
  const name = visible.find((v) => v.item.kind === 'identity')?.item.label ?? '';
  return new Set(
    [
      basename(home),
      ...name.split(/\s+/),
      // The full name joined as one word (a folder like ~/code/janedoe) is not a project.
      name.replace(/\s+/g, '')
    ]
      .map((w) => w.toLowerCase())
      .filter(Boolean)
  );
}

/** A label as one word: "Tidewick" and "tidewick" are the same; "Visual Studio Code" is one too. */
const labelWord = (label: string): string => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Items from different sources whose labels are the same word become one thing, joined to the
 * entity word of that name when there is one. Each label is kept as an alias.
 */
function mergeLabels(
  words: EntityPlan[],
  items: { id: string; item: RawItem }[],
  ignore: Set<string>
): { things: EntityPlan[]; aliases: Map<string, Set<string>> } {
  const aliases = new Map(words.map((w) => [w.token, new Set([w.token])]));
  const byWord = new Map<string, { id: string; item: RawItem }[]>();
  for (const i of items) {
    const w = labelWord(i.item.label);
    // A common word is two meanings as often as one, so it ties nothing, as in entity finding.
    if (w.length < 4 || COMMON.has(w) || ignore.has(w) || /^\d+$/.test(w)) continue;
    byWord.set(w, [...(byWord.get(w) ?? []), i]);
  }
  const things = [...words];
  for (const [word, group] of byWord) {
    const sources = [...new Set(group.map((g) => g.item.source))];
    if (sources.length < 2) continue;
    let thing = things.find((t) => t.token === word);
    if (!thing) {
      thing = { token: word, sources: [], itemIds: [], weight: 0 };
      things.push(thing);
      aliases.set(word, new Set([word]));
    }
    for (const g of group) {
      if (!thing.sources.includes(g.item.source)) thing.sources.push(g.item.source);
      if (!thing.itemIds.includes(g.id)) {
        thing.itemIds.push(g.id);
        thing.weight += Math.log1p(Math.max(0, g.item.weight));
      }
      aliases.get(word)!.add(g.item.label);
    }
  }
  return { things, aliases };
}

/** A repo makes a thing a project, an app or a package a tool; anything else is a topic word. */
function thingKind(sources: string[]): ThingKind {
  if (sources.includes('git')) return 'project';
  if (sources.includes('apps') || sources.includes('tools')) return 'tool';
  return 'topic';
}

/**
 * Writes the things the visible items share as entity nodes with their edges, and deletes those
 * no item names now. `home`'s name is never a thing. Returns the things written.
 */
export async function projectThings(
  visible: { id: string; item: RawItem }[],
  home: string
): Promise<EntityPlan[]> {
  const mem = await memory();
  await readDictionary();
  const ignore = ignoredWords(visible, home);
  // Names in messages and calendar titles are people, not themes: they never become things here.
  const eligible = visible.filter(
    (v) => v.item.source !== 'messages' && v.item.source !== 'calendar'
  );
  const merged = mergeLabels(findEntities(eligible, ignore), eligible, ignore);

  const entities = await mem.nodes({ type: 'entity', includeHidden: true });
  // A processor's thing (a person) keeps its node; the projection never writes over it. A word
  // that is such a thing's name is that thing too: a person's id comes from their handle, not
  // their name, so the name is matched by the slug rule the writer gives a name.
  const theirs = new Set(
    entities.filter((n) => n.facts.by).flatMap((n) => [n.id, `e:${slug(n.label)}`])
  );
  // A thing is a name: an everyday word is not one unless it names their own code, and a domain
  // glued to its name ("googlecom") is that name.
  const named = merged.things.filter(
    (t) =>
      !theirs.has(`e:${t.token}`) &&
      !fileWord(t.token) &&
      (t.sources.includes('git') || !plainWord(t.token))
  );
  const tokens = new Set(named.map((t) => t.token));
  const things: EntityPlan[] = [];
  for (const t of named) {
    const into = gluedName(t.token, tokens);
    const stem = into ? named.find((x) => x.token === into) : undefined;
    if (!stem) {
      things.push(t);
      continue;
    }
    for (const src of t.sources) if (!stem.sources.includes(src)) stem.sources.push(src);
    for (const id of t.itemIds) if (!stem.itemIds.includes(id)) stem.itemIds.push(id);
    stem.weight += t.weight;
    for (const a of merged.aliases.get(t.token) ?? []) merged.aliases.get(stem.token)?.add(a);
  }

  const items = new Map(visible.map((v) => [v.id, v.item]));
  const bucketOf = new Map(
    (await mem.nodes({ type: 'item' })).map((n) => [n.id, n.bucket as BucketSlug | null])
  );
  const overrides = (await mem.getSetting<Record<string, BucketSlug>>('bucket-overrides')) ?? {};
  const nodes: NodeInput[] = things.map((t) => {
    const counts = new Map<BucketSlug, number>();
    for (const id of t.itemIds) {
      const b = bucketOf.get(id);
      if (b) counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    // A word with its own repo is a project; otherwise the bucket most of its items share.
    const bucket = t.sources.includes('git')
      ? 'projects'
      : (overrides[`e:${t.token}`] ??
        [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ??
        'projects');
    const evidence = t.itemIds.map((id) => items.get(id));
    // First seen is the earliest first activity (a repo's first commit), not its last.
    const firsts = evidence
      .map((i) => i?.firstAt ?? i?.at)
      .filter((at): at is string => !!at)
      .sort();
    const seen = evidence
      .map((i) => i?.at)
      .filter((at): at is string => !!at)
      .sort();
    return {
      id: `e:${t.token}`,
      type: 'entity',
      // Its name as people write it ("New Altitude"); the id keeps the run-together word.
      label: thingName(t.token, [...(merged.aliases.get(t.token) ?? [])]),
      text: `${t.token}: seen in ${t.sources.join(', ')}`,
      bucket,
      weight: t.weight,
      at: seen.at(-1) ?? null,
      facts: {
        kind: thingKind(t.sources),
        aliases: [...(merged.aliases.get(t.token) ?? [])],
        handles: t.itemIds,
        firstSeen: firsts[0] ?? null,
        lastSeen: seen.at(-1) ?? null,
        sources: t.sources.length,
        items: t.itemIds.length
      }
    };
  });
  if (nodes.length) {
    const vectors = await embed(nodes.map((n) => n.text ?? n.label));
    nodes.forEach((n, i) => (n.embedding = vectors[i]));
  }

  const written = new Set(nodes.map((n) => n.id));
  await mem.deleteNodes(entities.filter((n) => !n.facts.by && !written.has(n.id)).map((n) => n.id));
  await mem.clearEdges(['mentions']);
  await mem.clearEdges(['in-bucket'], 'entity');
  await mem.upsertNodes(nodes);
  await mem.upsertEdges([
    ...entityEdges(things),
    ...nodes.map((n) => ({ from: n.id, to: `b:${n.bucket}`, kind: 'in-bucket', weight: 1 }))
  ]);
  return things;
}
