// Command K's search as you type (docs/decisions/2026-12-07_command-k-finds-as-you-type.md): files,
// pages, messages, mail, list items, people, Memory and the user's own chats, from what Uuli keeps
// on this Mac. It finds with the one search a chat's search_memory and recall use too
// (`kept-search.ts`): words as prefixes, and from four letters meaning, over passages, nodes and the
// list. Nothing leaves the Mac. Show in Finder opens only files known to memory inside the selected home.
import { here } from './words.ts';
import { existsSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import type { MemoryNode } from '@uuli/contract';

import { memory, type Memory } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import { isUnavailable, showInFolder } from '@uuli/platform';
import { presentable } from '#lib/memory/known.ts';
import {
  FIND_KINDS,
  FIND_PER_GROUP,
  type FindAnswer,
  type FindHit,
  type FindKind
} from '#lib/shell/find.ts';
import { savedDrafts } from './drafts.ts';
import { searchChats } from './chat-search.ts';
import { isScratchCopy, readHome } from './homes.ts';
import {
  FIND_MEANING,
  filesOfDocs,
  listFound,
  merged,
  nodesByMeaning,
  nodesByWords,
  passagesByMeaning,
  passagesByWords,
  searchWords,
  wordsOf,
  tokensOf,
  type NodeFound,
  type PassageFound
} from './kept-search.ts';
import { nodesNow } from './nodes-now.ts';

/** How much of a kept text the preview shows. */
export const PREVIEW_CHARS = 1_000;
/** Meaning search starts at this many letters: shorter, it finds noise. */
export const MEANING_FROM = 4;
/** How many hits each source reads before the guard and the cut to `FIND_PER_GROUP`. */
const READ_MAX = 12;

export { FIND_MEANING, wordsOf };

const cut = (s: string, max: number): string =>
  s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;

/** The group a passage shows in, or null for kinds the box does not list. */
function groupOf(p: { source: string; kind: string }): FindKind | null {
  if (p.source === 'mail' || p.kind === 'mail') return 'mail';
  if (p.kind === 'message' || p.kind === 'alert') return 'message';
  if (p.kind === 'doc') return 'file';
  if (p.kind === 'page') return 'page';
  return null;
}

/** A stored vector as numbers, or null. */
const vectorOf = (s: string | null): number[] | null =>
  s ? (JSON.parse(s) as number[]).map(Number) : null;

/** The site a page passage names at its end, "Title (site)". */
const siteOf = (text: string): string | null => /\(([^()]+)\)\s*$/.exec(text)?.[1] ?? null;

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Only an http or https address is offered as a link. */
const linkOf = (url: string | null): string | undefined =>
  url && /^https?:\/\//i.test(url) ? url : undefined;

const folderOf = (key: string): string => key.split(/[\\/]/).slice(0, -1).join('/') || key;

function passageHit(p: PassageFound, kind: FindKind, file?: { id: string; key: string }): FindHit {
  const at = p.at ? new Date(p.at).toISOString() : null;
  const text = cut(p.text, PREVIEW_CHARS);
  const mine = p.from_me === true;
  if (kind === 'file')
    return {
      id: file?.id ?? p.item,
      kind,
      title: p.title ?? 'A document',
      ...(file ? { hint: folderOf(file.key), where: file.key, file: file.id } : {}),
      at,
      text
    };
  if (kind === 'page') {
    const url = linkOf(p.url);
    const site = hostOf(url ?? null) ?? siteOf(p.text);
    return {
      id: p.id,
      kind,
      title: p.title ?? site ?? 'A page',
      ...(site ? { hint: site } : {}),
      ...(url ? { url } : {}),
      at,
      text
    };
  }
  // A message or a mail: the words lead, who wrote them beside.
  const by = mine ? 'You' : (p.who ?? null);
  const place = p.title?.replace(/^[^,]*,\s*/, '') ?? null;
  return {
    id: p.id,
    kind,
    title: cut(p.text.replace(/\s+/g, ' ').trim(), 140),
    hint:
      [by, kind === 'mail' && p.title && p.title !== by ? p.title : null]
        .filter(Boolean)
        .join(' · ') ||
      (place ?? (kind === 'mail' ? 'Mail' : 'Message')),
    at,
    text,
    ...(p.who && !mine ? { who: p.who } : {}),
    ...(mine ? { mine } : {})
  };
}

const nodeKind = (n: NodeFound): FindKind =>
  n.type === 'item'
    ? 'file'
    : n.type === 'entity' && n.facts.kind === 'person'
      ? 'person'
      : 'memory';

const MEMORY_SAYS: Record<string, string> = {
  topic: 'Topic',
  observation: 'Uuli concluded',
  entity: 'Thing'
};

function nodeHit(n: NodeFound & { corrected?: true }): FindHit {
  const kind = nodeKind(n);
  const at = n.at ? new Date(n.at).toISOString() : null;
  if (kind === 'file')
    return {
      id: n.id,
      kind,
      title: n.label,
      ...(n.key ? { hint: folderOf(n.key), where: n.key, file: n.id } : {}),
      at
    };
  return {
    id: n.id,
    kind,
    title: n.label,
    hint:
      kind === 'person' ? 'Person' : n.corrected ? 'You told Uuli' : (MEMORY_SAYS[n.type] ?? ''),
    href: `/memory#thing=${encodeURIComponent(n.id)}&name=${encodeURIComponent(n.label)}`,
    at
  };
}

/**
 * Everything the box finds for `q`, grouped in `FIND_KINDS` order, at most `FIND_PER_GROUP` a
 * group. `vector` stands in for the query's own (tests).
 */
export async function quickFind(
  q: string,
  opts: { filter?: 'messages' | 'tasks'; vector?: (q: string) => Promise<number[]> } = {}
): Promise<FindAnswer> {
  const started = performance.now();
  const words = searchWords(q);
  const empty: FindAnswer = { q, groups: [], ms: 0 };
  if (!words.length) return empty;
  if (opts.filter === 'tasks') {
    let list = await listFound(words, { most: false, limit: READ_MAX });
    if (!list.length && words.length >= 3)
      list = await listFound(words, { most: true, limit: READ_MAX });
    return {
      q,
      groups: list.length ? [{ kind: 'item', hits: list.map((f) => itemHit(f.item)) }] : [],
      ms: Math.round(performance.now() - started)
    };
  }
  const messages = opts.filter === 'messages';
  const mem = await memory();
  const meaning = q.replace(/\s+/g, '').length >= MEANING_FROM;
  const embedQ = opts.vector ?? ((s: string) => embedOne(s, { query: true }));
  const vectorP = meaning ? embedQ(q.trim()).catch(() => null) : Promise.resolve(null);
  const [found, chats, v, drafts] = await Promise.all([
    keptByWords(mem, words, messages),
    searchChats(q, undefined, messages).catch((e: unknown) => {
      console.error('uuli: chats could not be searched', e);
      return [];
    }),
    vectorP,
    messages ? [] : savedDrafts()
  ]);
  const { passages: byWords, nodes, list } = found;
  const [byMeaning, memNear] = v
    ? await Promise.all([
        passagesByMeaning(mem, v, { listed: true, limit: READ_MAX * 2, min: FIND_MEANING }),
        messages ? [] : nodesByMeaning(mem, v, { limit: READ_MAX, min: FIND_MEANING })
      ])
    : [[], []];

  // Passages: best first, words and meaning together, once each; a document once for all its
  // passages.
  const seen = new Set<string>();
  const passages = merged(byWords, byMeaning).filter((p) => {
    const g = groupOf(p);
    if (messages && g !== 'message') return false;
    const key = g === 'file' ? `file:${p.item}` : p.id;
    if (!g || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const docs = await filesOfDocs(
    mem,
    passages.filter((p) => groupOf(p) === 'file')
  );

  // Memory's nodes as the truth layer has them, only what Memory itself would show.
  const nodeSeen = new Set<string>();
  const shownNodes = (
    await nodesNow([...nodes, ...memNear].filter((n) => !nodeSeen.has(n.id) && nodeSeen.add(n.id)))
  ).filter((n) =>
    presentable({
      id: n.id,
      type: n.type as MemoryNode['type'],
      label: n.label,
      weight: n.weight,
      hidden: n.hidden,
      ...(n.corrected ? { corrected: true } : {})
    })
  );

  const typed = tokensOf(q);
  const nameQuery = q.trim().normalize('NFC').toLowerCase();
  const home = readHome();
  const draftHits = drafts
    .flatMap((d) => {
      const filename = basename(d.file);
      const name = filename.normalize('NFC').toLowerCase();
      const exact = name === nameQuery || basename(name, '.md') === nameQuery;
      const terms = tokensOf(filename + ' ' + d.title);
      if (!exact && !typed.every((w) => terms.some((term) => term.startsWith(w)))) return [];
      return [
        {
          exact,
          hit: {
            kind: 'file' as const,
            id: 'draft:' + d.id,
            title: filename,
            hint: d.title,
            href: '/drafts/' + encodeURIComponent(d.id),
            where: home && d.file.startsWith(home + sep) ? '~' + d.file.slice(home.length) : d.file
          }
        }
      ];
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact));
  const candidates: FindHit[] = [
    ...draftHits.map((d) => d.hit),
    ...passages.map((p) => passageHit(p, groupOf(p)!, docs.get(p.item))),
    ...shownNodes.map((n) => nodeHit(n)),
    ...list.map((f) => itemHit(f.item))
  ];

  // A file found by its name and by its words shows once, with its words.
  const files = new Set<string>();
  const shown = candidates.filter((c) => {
    const key = c.where ?? c.file;
    if (c.kind !== 'file' || !key) return true;
    if (files.has(key)) return false;
    files.add(key);
    return true;
  });

  const groups = FIND_KINDS.flatMap((kind) => {
    const hits = shown
      .filter((h) => h.kind === kind)
      .slice(0, messages ? READ_MAX : FIND_PER_GROUP);
    return hits.length ? [{ kind, hits }] : [];
  });
  return {
    q,
    groups,
    ...(chats.length ? { chats } : {}),
    ms: Math.round(performance.now() - started)
  };
}

/**
 * What the box finds by words: every word typed, as prefixes; with three words or more and nothing
 * holding them all, most of them, as a chat's search does.
 */
async function keptByWords(mem: Memory, words: string[], messages: boolean) {
  const read = (most: boolean) =>
    Promise.all([
      passagesByWords(mem, words, { listed: true, perGroup: READ_MAX * 2, most }),
      messages ? [] : nodesByWords(mem, words, { limit: READ_MAX, most }),
      messages ? [] : listFound(words, { most, limit: READ_MAX })
    ]).then(([passages, nodes, list]) => ({ passages, nodes, list }));
  const all = await read(false);
  if (words.length < 3 || all.passages.length + all.nodes.length + all.list.length) return all;
  return read(true);
}

/** An open list item as a row of the box. */
function itemHit(k: Awaited<ReturnType<typeof listFound>>[number]['item']): FindHit {
  return {
    id: k.id,
    kind: 'item' as const,
    title: k.summary ?? k.title,
    ...(k.who ? { hint: k.who } : {}),
    at: k.due ? new Date(k.due).toISOString() : null,
    href: `/list#item=${encodeURIComponent(k.id)}`
  };
}

/** Why Show in Finder did not open, in Uuli's words. */
export interface FinderRefusal {
  ok: false;
  said: string;
}

/**
 * Show in Finder for a file memory knows, by its node id: never a path the page gave. Only inside
 * the home Uuli reads, only a file still there, and never from a test copy, which shows a person
 * who is not this Mac's.
 */
export async function showFoundFile(
  id: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ ok: true } | FinderRefusal> {
  if (isScratchCopy(env))
    return { ok: false, said: `A test copy does not open ${here.fileManager}.` };
  const home = readHome(env);
  const node = await (await memory()).node(id);
  if (!home || !node || node.hidden || node.source !== 'files' || node.kind !== 'file' || !node.key)
    return { ok: false, said: 'Uuli does not know that file.' };
  const root = resolve(home);
  const path = resolve(node.key.startsWith('~') ? join(root, node.key.slice(1)) : node.key);
  if (!path.startsWith(root + sep) || !existsSync(path))
    return { ok: false, said: 'That file is no longer where Uuli saw it.' };
  const shown = await showInFolder(path);
  if (isUnavailable(shown)) return { ok: false, said: shown.reason };
  return shown ? { ok: true } : { ok: false, said: `${here.fileManager} did not open.` };
}
