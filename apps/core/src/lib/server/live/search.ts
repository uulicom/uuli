// A chat's file search: names, text, or both, in one folder (the home by default). Spotlight on a
// real home, `git grep` inside a repo, and a bounded walk in a scratch copy or when Spotlight gives
// nothing. Every hit passes `check`; at most `HITS_MAX` come back.
import { here } from '../words.ts';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { gitEnv } from '@uuli/funnel';
import { cloudOnly, os, run } from '@uuli/platform';
import { cutLine, said, type LiveLine, type LiveRead } from './lines.ts';
import { check, NOT_WALKED, REFUSED, refusalOf, shown, titlesOnlyAt } from './scope.ts';

export const HITS_MAX = 30;
/** How long one search may take, and how many entries a walk looks at. */
export const SEARCH_MS = 8_000;
const WALK_MAX = 20_000;
/** The largest file a walk reads for text. */
const WALK_FILE_BYTES = 1024 * 1024;
const HIT_CHARS = 200;

type What = 'names' | 'text' | 'both';

/** One hit: a path, and for a text hit its line number and line. */
interface Hit {
  path: string;
  line?: number;
  text?: string;
}

/** The repo a folder is in, when there is one: the nearest folder above holding `.git`. */
function repoOf(folder: string, stop: string): string | null {
  for (let d = folder; d.startsWith(stop); d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (d === dirname(d)) break;
  }
  return null;
}

/** Walks `root` breadth first, bounded, skipping what a chat may not open and what is never walked. */
async function walk(
  root: string,
  homeReal: string,
  until: number,
  visit: (path: string, isFile: boolean) => Promise<boolean>
): Promise<void> {
  const queue = [root];
  let seen = 0;
  while (queue.length && seen < WALK_MAX && Date.now() < until) {
    const dir = queue.shift()!;
    const found = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!found) continue;
    for (const e of found) {
      if (++seen > WALK_MAX || Date.now() >= until) return;
      if (NOT_WALKED.has(e.name)) continue;
      const path = join(dir, e.name);
      if (refusalOf(path, homeReal)) continue;
      if (e.isDirectory()) {
        queue.push(path);
        if (await visit(path, false)) return;
      } else if (e.isFile() && (await visit(path, true))) return;
    }
  }
}

/** The lines of a small text file that hold `q`, or none for a binary or large file. */
async function linesWith(path: string, q: string): Promise<{ line: number; text: string }[]> {
  const s = await stat(path).catch(() => null);
  if (!s || s.size > WALK_FILE_BYTES) return [];
  const buf = await readFile(path).catch(() => null);
  if (!buf || buf.subarray(0, 8192).includes(0)) return [];
  const out: { line: number; text: string }[] = [];
  buf
    .toString('utf8')
    .split('\n')
    .forEach((text, i) => {
      if (text.toLowerCase().includes(q)) out.push({ line: i + 1, text });
    });
  return out;
}

/** Spotlight's answer, one path a line; none off the Mac or in a scratch copy. */
async function spotlight(args: string[], until: number): Promise<string[]> {
  if (os !== 'darwin' || process.env.UULI_SCAN_HOME) return [];
  const r = await run('/usr/bin/mdfind', args, { timeoutMs: Math.max(500, until - Date.now()) });
  return r.ok ? r.stdout.split('\n').filter(Boolean) : [];
}

/** `git grep` in a repo: fixed words, any case, text files, untracked ones too. */
async function gitGrep(repo: string, folder: string, q: string, home: string): Promise<Hit[]> {
  const r = await run(
    'git',
    [
      '-C',
      repo,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '--no-pager',
      'grep',
      '-n',
      '-I',
      '-F',
      '-i',
      '--untracked',
      '--max-count',
      '5',
      '-e',
      q,
      '--',
      folder
    ],
    { env: gitEnv(home), timeoutMs: SEARCH_MS }
  );
  // Exit 1 is "no match"; anything else with no output is a failure, read as none.
  return r.stdout.split('\n').flatMap((l) => {
    const m = /^(.+?):(\d+):(.*)$/.exec(l);
    return m ? [{ path: join(repo, m[1]), line: Number(m[2]), text: m[3] }] : [];
  });
}

/** A name or a query evened out: lowercase, and "-", "_", "." between words read as a space. */
const evenName = (s: string) =>
  s
    .toLowerCase()
    .replace(/(?<=[\p{L}\p{N}])[-_.\s]+(?=[\p{L}\p{N}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Whether a file's name holds the query: as written, with "-", "_" and spaces read the same
 * ("release notes" finds "release-notes-2.4.md"), or every word of it in any order.
 */
export function nameMatches(name: string, query: string): boolean {
  const n = evenName(name);
  const q = evenName(query);
  if (!q) return false;
  if (n.includes(q)) return true;
  const words = q.split(' ').filter((w) => w.length >= 2);
  const parts = n.split(/[^\p{L}\p{N}]+/u);
  return words.length > 1 && words.every((w) => parts.some((p) => p.startsWith(w)));
}

/**
 * File names and lines of text that hold `query`, in `folder` (the home when left out). Names
 * match anywhere in the name, any case, words joined by "-", "_" or a space alike (`nameMatches`);
 * text matches the words as written, any case.
 */
export async function searchFiles(
  query: string,
  folder: string | undefined,
  what: What,
  limit: number,
  access: AccessChoice | null,
  offset = 0,
  walkOnly = false
): Promise<LiveRead> {
  const q = query.trim();
  if (q.length < 2) return said('Give at least two letters to search for.');
  const c = check(folder ?? '~', access);
  if (!c.ok) return said(REFUSED[c.why]);
  const max = Math.min(HITS_MAX, Math.max(1, Math.floor(limit)));
  const until = Date.now() + SEARCH_MS;
  const lower = q.toLowerCase();
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const add = (h: Hit) => {
    const key = `${h.path}:${h.line ?? ''}`;
    if (seen.has(key) || hits.length >= max) return;
    // Spotlight and git may name a path outside the scope's rules: each is checked again.
    const ok = check(h.path, access);
    if (!ok.ok) return;
    // A file in a folder set to titles and dates only matches by name, never by its text.
    if (h.line !== undefined && titlesOnlyAt(ok.path, access)) return;
    seen.add(key);
    if (seen.size > offset) hits.push(h);
  };

  if (what !== 'text') {
    if (!walkOnly)
      for (const p of await spotlight(['-onlyin', c.path, '-name', q], until)) add({ path: p });
    if (!seen.size)
      await walk(c.path, c.homeReal, until, async (path) => {
        if (nameMatches(basename(path), q)) add({ path });
        return hits.length >= max;
      });
  }
  if (what !== 'names' && hits.length < max) {
    const repo = !walkOnly && repoOf(c.path, c.homeReal);
    if (repo) for (const h of await gitGrep(repo, c.path, q, c.home)) add(h);
    else {
      if (!walkOnly)
        for (const p of await spotlight(['-onlyin', c.path, q], until)) {
          if (hits.length >= max || Date.now() >= until) break;
          if (titlesOnlyAt(p, access)) continue;
          for (const l of (await linesWith(p, lower)).slice(0, 3)) add({ path: p, ...l });
        }
      if (hits.length < max)
        await walk(c.path, c.homeReal, until, async (path, isFile) => {
          if (walkOnly && isFile) {
            const file = check(path, access);
            if (!file.ok || file.path !== path || (await cloudOnly([path])).has(path)) return false;
          }
          if (isFile && !titlesOnlyAt(path, access))
            for (const l of (await linesWith(path, lower)).slice(0, 3)) add({ path, ...l });
          return hits.length >= max;
        });
    }
  }
  if (!hits.length)
    return said(
      `Nothing in ${shown(c.path, c.home) === '~' ? 'the home folder' : 'that folder'} holds those words${what === 'names' ? ' in its name' : ''}.`
    );
  const clean = hits.map((h) => cutLine(h.text?.trim() ?? '', HIT_CHARS));
  const lines: LiveLine[] = hits.map((h, i) => {
    const where = shown(h.path, c.home);
    return {
      cite: `file:${where}${h.line ? `#L${h.line}` : ''}`,
      text: '',
      label: `${basename(h.path)}, found just now`,
      passage: {
        passage: h.line ? `${where}, line ${h.line}: ${clean[i]}` : where,
        head: h.line ? 'Found in a file' : 'A name that matches',
        mine: false,
        file: true
      }
    };
  });
  const notes = [
    ...(hits.length >= max
      ? [`There may be more. Repeat the same search with offset ${offset + max}.`]
      : []),
    'Open a hit with read_file to read around it.'
  ];
  return { heading: `Read just now, on this ${here.computer}`, lines, notes };
}
