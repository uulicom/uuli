import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { readHome } from '#lib/server/homes.ts';
import { topicNotes } from '#lib/server/topic-notes.ts';
import { nodesNow } from '#lib/server/nodes-now.ts';
import { gluedDuplicates, presentable } from '#lib/server/presentable.ts';
import { thingName } from '#lib/server/processors/plain-words.ts';
import { oneEach } from '#lib/memory-map/repeats.ts';

const aliasesOf = (f: Record<string, unknown> | undefined): unknown[] =>
  Array.isArray(f?.aliases) ? f.aliases : [];

/**
 * The memory map: the whole graph, or one node's neighbourhood with ?around=<id>. An observation or a
 * topic is read through the truth layer (`nodesNow`): one the user replaced shows their words.
 */
export async function GET({ url }) {
  const mem = await memory();
  const around = url.searchParams.get('around');
  if (around) {
    const g = await mem.neighbourhood(around, Number(url.searchParams.get('depth') ?? 2));
    const nodes = await nodesNow(
      g.nodes.filter(presentable).map((n) => ({
        id: n.id,
        type: n.type,
        label: n.label,
        bucket: n.bucket,
        source: n.source,
        weight: n.weight,
        hidden: n.hidden,
        text: n.text,
        ...(n.type === 'observation' && n.facts?.open === true ? { open: true as const } : {}),
        facts: n.facts
      }))
    );
    const ids = new Set(nodes.map((n) => n.id));
    const topic = nodes.find((n) => n.id === around && n.type === 'topic' && !n.corrected);
    return json({
      ...(topic ? { relatedNotes: await topicNotes(topic.label, topic.facts?.topic) } : {}),
      nodes: await withTimes(around, nodes),
      edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
    });
  }
  // Only what a person would call a thing (2026-12-05): no topic still named by its keywords, no
  // everyday word as a thing. Edges to what is left out go with it.
  const g = await mem.graph(Number(url.searchParams.get('limit') ?? 400));
  // The graph carries no facts; what decides what is shown (a thing's kind and spellings, a topic
  // left unnamed) is read beside it.
  const facts = new Map(
    (
      await mem.db.query<{ id: string; facts: Record<string, unknown> }>(
        `select id, facts from nodes where id = any($1) and type in ('entity', 'topic', 'observation')`,
        [g.nodes.map((n) => n.id)]
      )
    ).rows.map((r) => [r.id, r.facts])
  );
  const shown = g.nodes.filter((n) => presentable({ ...n, facts: facts.get(n.id) }));
  const glued = gluedDuplicates(shown.filter((n) => n.type === 'entity').map((n) => n.label));
  const named = shown
    .filter((n) => !(n.type === 'entity' && glued.has(n.label)))
    // A thing written before its name was kept as people write it ("newaltitude").
    .map((n) =>
      n.type === 'entity'
        ? {
            ...n,
            label: thingName(n.label, aliasesOf(facts.get(n.id)))
          }
        : {
            ...n,
            // Rests only on asks and promises not done yet: Memory lists it under Still open.
            ...(n.type === 'observation' && facts.get(n.id)?.open === true
              ? { open: true as const }
              : {})
          }
    );
  const nodes = await filesWhere(await nodesNow(named));
  const ids = new Set(nodes.map((n) => n.id));
  // A thing seen again and again under one name (a weekly standup) is one entry, with its count.
  const one = oneEach(
    nodes,
    g.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
  );
  return json({ ...g, ...one });
}

/** File items that count rather than name a thing seen: a folder, a file type, a month of files. */
const SUMMARY_KINDS = new Set(['folder', 'file-type', 'file-month']);

/**
 * Each file with the folder it is in now (`where`, as "Documents/Mum"), and the counts marked as
 * such. A file that moved leaves its old node behind: when the home is read and the old path is
 * gone while one of the same name is still there, only the one still there shows, so Memory never
 * names a place the file left (a blind run, 8 Dec: Memory showed a file under Downloads while chat
 * said Documents, Mum folder).
 */
async function filesWhere<N extends { id: string; type: string; source?: string; label: string }>(
  nodes: N[]
): Promise<(N & { where?: string; summary?: true })[]> {
  const ids = nodes.filter((n) => n.type === 'item' && n.source === 'files').map((n) => n.id);
  if (!ids.length) return nodes;
  const r = await (
    await memory()
  ).db.query<{ id: string; kind: string | null; key: string | null }>(
    `select id, kind, key from nodes where id = any($1)`,
    [ids]
  );
  const facts = new Map(r.rows.map((x) => [x.id, x]));
  const home = readHome();
  const there = (key: string): boolean | null =>
    home && key.startsWith('~/') ? existsSync(join(home, key.slice(2))) : null;
  const out = nodes.map((n): N & { where?: string; summary?: true; gone?: true } => {
    const f = facts.get(n.id);
    if (!f?.kind) return n;
    if (SUMMARY_KINDS.has(f.kind)) return { ...n, summary: true };
    if (f.kind !== 'file' || !f.key) return n;
    const folder = f.key.split(/[\\/]/).slice(0, -1).join('/').replace(/^~\/?/, '');
    return {
      ...n,
      ...(folder ? { where: folder } : {}),
      ...(there(f.key) === false ? { gone: true as const } : {})
    };
  });
  const present = new Set(
    out.filter((n) => n.where !== undefined && !n.gone).map((n) => n.label.trim().toLowerCase())
  );
  return out
    .filter((n) => !(n.gone && present.has(n.label.trim().toLowerCase())))
    .map(({ gone: _gone, ...n }) => n as N & { where?: string; summary?: true });
}

/** An item seen more than once under its name: how many times, and its first and last time. */
async function withTimes<
  N extends { id: string; type: string; label: string; source?: string | null }
>(id: string, nodes: N[]): Promise<(N & { times?: number; first?: string; last?: string })[]> {
  const n = nodes.find((x) => x.id === id);
  if (n?.type !== 'item') return nodes;
  const r = await (
    await memory()
  ).db.query<{ times: number; first: string | null; last: string | null }>(
    `select count(*)::int as times, min(at) as first, max(at) as last from nodes
      where type = 'item' and not hidden and source is not distinct from $1
        and lower(trim(label)) = lower(trim($2))`,
    [n.source ?? null, n.label]
  );
  const { times, first, last } = r.rows[0] ?? { times: 1, first: null, last: null };
  if (times < 2) return nodes;
  const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : undefined);
  return nodes.map((x) => (x.id === id ? { ...x, times, first: iso(first), last: iso(last) } : x));
}
