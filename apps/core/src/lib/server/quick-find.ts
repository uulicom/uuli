// Command K's search as you type (docs/decisions/2026-12-07_command-k-finds-as-you-type.md): files,
// pages, messages, mail, list items, people, Memory and the user's own chats, from what Uuli keeps
// on this Mac. It finds with the one search a chat's search_memory and recall use too
// (`kept-search.ts`): words as prefixes, and from four letters meaning, over passages, nodes and the
// list. Every hit but a chat is judged by the user's own rules and the secret check before it is
// shown, and nothing leaves the Mac. Show in Finder opens only a file memory knows, inside the home
// Uuli reads.
import { existsSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import type { MemoryNode } from '@uuli/contract';
import { looksLikeOneTimeCode, looksSecret } from '@uuli/funnel';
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
import { openMatcher, type Judged } from './gate/match.ts';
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

/** What the guard reads of a passage: its title and its words, with its vector when it holds all. */
function judgedPassage(p: PassageFound): Judged {
  const text = p.title && !p.text.startsWith(p.title) ? `${p.title}: ${p.text}` : p.text;
  const v = text.length <= 1_000 ? vectorOf(p.embedding) : null;
  return { text, mine: true, ...(v ? { vector: v } : {}) };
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
  opts: { vector?: (q: string) => Promise<number[]> } = {}
): Promise<FindAnswer> {
  const started = performance.now();
  const words = searchWords(q);
  const empty: FindAnswer = { q, groups: [], held: { rules: 0, secrets: 0 }, ms: 0 };
  if (!words.length) return empty;
  const mem = await memory();
  const meaning = q.replace(/\s+/g, '').length >= MEANING_FROM;
  const embedQ = opts.vector ?? ((s: string) => embedOne(s, { query: true }));
  const vectorP = meaning ? embedQ(q.trim()).catch(() => null) : Promise.resolve(null);
  const [found, chats, matcher, v, drafts] = await Promise.all([
    keptByWords(mem, words),
    searchChats(q).catch((e: unknown) => {
      console.error('uuli: chats could not be searched', e);
      return [];
    }),
    openMatcher(),
    vectorP,
    savedDrafts()
  ]);
  const { passages: byWords, nodes, list } = found;
  const [byMeaning, memNear] = v
    ? await Promise.all([
        passagesByMeaning(mem, v, { listed: true, limit: READ_MAX * 2, min: FIND_MEANING }),
        nodesByMeaning(mem, v, { limit: READ_MAX, min: FIND_MEANING })
      ])
    : [[], []];

  // Passages: best first, words and meaning together, once each; a document once for all its
  // passages.
  const seen = new Set<string>();
  const passages = merged(byWords, byMeaning).filter((p) => {
    const g = groupOf(p);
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
            href: '/make?draft=' + encodeURIComponent(d.id),
            where: home && d.file.startsWith(home + sep) ? '~' + d.file.slice(home.length) : d.file
          },
          judged: { text: d.title + ' ' + filename, mine: true }
        }
      ];
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact));
  const candidates: { hit: FindHit; judged: Judged }[] = [
    ...draftHits,
    ...passages.map((p) => {
      const g = groupOf(p)!;
      return { hit: passageHit(p, g, docs.get(p.item)), judged: judgedPassage(p) };
    }),
    ...shownNodes.map((n) => ({
      hit: nodeHit(n),
      judged: { text: [n.label, n.text].filter(Boolean).join(': '), mine: true }
    })),
    ...list.map((f) => {
      const hit = itemHit(f.item);
      return { hit, judged: { text: hit.title, mine: true } };
    })
  ];

  // A file found by its name and by its words shows once, with its words.
  const files = new Map<string, number>();
  const unique = candidates.filter((c, i) => {
    const key = c.hit.where ?? c.hit.file;
    if (c.hit.kind !== 'file' || !key) return true;
    if (files.has(key)) return false;
    files.set(key, i);
    return true;
  });

  // The guard on the user's own screen: their own rules and the secret check, as for their own
  // words. The categories kept from their AI do not hide what is on their own Mac from them.
  const verdicts = await matcher.judge(unique.map((c) => c.judged));
  const held = { rules: 0, secrets: 0 };
  const shown: FindHit[] = [];
  unique.forEach((c, i) => {
    const v = verdicts[i];
    // A secret or a one-time code that slipped past the guard at storage never shows either.
    if (looksSecret(c.judged.text) || looksLikeOneTimeCode(c.judged.text)) held.secrets++;
    else if (v === null) shown.push(c.hit);
    else if (v === 'credentials') held.secrets++;
    else held.rules++;
  });

  const groups = FIND_KINDS.flatMap((kind) => {
    const hits = shown.filter((h) => h.kind === kind).slice(0, FIND_PER_GROUP);
    return hits.length ? [{ kind, hits }] : [];
  });
  return {
    q,
    groups,
    ...(chats.length ? { chats } : {}),
    held,
    ms: Math.round(performance.now() - started)
  };
}

/**
 * What the box finds by words: every word typed, as prefixes; with three words or more and nothing
 * holding them all, most of them, as a chat's search does.
 */
async function keptByWords(mem: Memory, words: string[]) {
  const read = (most: boolean) =>
    Promise.all([
      passagesByWords(mem, words, { listed: true, perGroup: READ_MAX * 2, most }),
      nodesByWords(mem, words, { limit: READ_MAX, most }),
      listFound(words, { most, limit: READ_MAX })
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
  if (isScratchCopy(env)) return { ok: false, said: 'A test copy does not open Finder.' };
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
  return shown ? { ok: true } : { ok: false, said: 'Finder did not open.' };
}
