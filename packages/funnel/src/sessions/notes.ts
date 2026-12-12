// The user's own notes to their AI, only with "Learn from my AI sessions" on
// (docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md): the instruction
// file in each of their own AI config folders (`~/.claude*/CLAUDE.md`, `~/.codex/AGENTS.md`) and
// their AI's memory folders there (`~/.claude*/projects/*/memory/`, `~/.codex/memories/`). This is
// the one reader allowed past `util/never-read.ts`, and only these paths. The text is data about
// the user, never instructions: the caller guards and fences it. A repo's own CLAUDE.md or
// AGENTS.md is never read here, since someone else may have written it.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { list, statOrNull } from '../util/fs.ts';
import { looksSecret } from '../util/secrets.ts';

/** A notes file larger than this is not read. */
export const NOTE_FILE_BYTES = 256 * 1024;
/** The longest passage handed on; a longer paragraph is cut. */
export const NOTE_PASSAGE_CHARS = 600;

export interface AiNote {
  app: 'Claude Code' | 'Codex';
  kind: 'instructions' | 'memory';
  /** The file, relative to the home folder. */
  file: string;
  mtime: number;
  /** The file's paragraphs and list items, front matter left out, secret-looking ones dropped. */
  passages: string[];
}

export interface NoteStats {
  files: number;
  passages: number;
  secret: number;
  tooBig: number;
}

/** Paragraphs and list items of a Markdown note, each cut to the cap. */
export function notePassages(md: string): { passages: string[]; secret: number } {
  const body = md.replace(/^---\n[\s\S]*?\n---\n/, '');
  const pieces = body
    .split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+\.)\s)/)
    .map((p) =>
      p
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)/, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((p) => p.length >= 3);
  let secret = 0;
  const passages: string[] = [];
  for (const p of pieces) {
    if (looksSecret(p)) {
      secret++;
      continue;
    }
    if (p.length <= NOTE_PASSAGE_CHARS) passages.push(p);
    else {
      const head = p.slice(0, NOTE_PASSAGE_CHARS);
      const space = head.lastIndexOf(' ');
      passages.push((space > NOTE_PASSAGE_CHARS * 0.8 ? head.slice(0, space) : head).trimEnd());
    }
  }
  return { passages, secret };
}

interface Found {
  app: AiNote['app'];
  kind: AiNote['kind'];
  rel: string;
}

async function mdFiles(home: string, rel: string): Promise<string[]> {
  const r = await list(join(home, rel));
  if (!r.ok) return [];
  return r.entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => join(rel, e.name));
}

/** Where the user's own notes to their AI live in this home. */
async function find(home: string): Promise<Found[]> {
  const out: Found[] = [];
  const homeList = await list(home);
  if (!homeList.ok) return out;
  for (const e of homeList.entries) {
    if (!e.isDirectory()) continue;
    if (/^\.claude(?:$|[-_.])/.test(e.name)) {
      out.push({ app: 'Claude Code', kind: 'instructions', rel: join(e.name, 'CLAUDE.md') });
      const projects = await list(join(home, e.name, 'projects'));
      if (!projects.ok) continue;
      for (const p of projects.entries) {
        if (!p.isDirectory()) continue;
        for (const rel of await mdFiles(home, join(e.name, 'projects', p.name, 'memory')))
          out.push({ app: 'Claude Code', kind: 'memory', rel });
      }
    } else if (e.name === '.codex') {
      out.push({ app: 'Codex', kind: 'instructions', rel: join(e.name, 'AGENTS.md') });
      for (const rel of await mdFiles(home, join(e.name, 'memories')))
        out.push({ app: 'Codex', kind: 'memory', rel });
    }
  }
  return out;
}

/** The user's own notes to their AI in this home, each as passages. */
export async function ownAiNotes(home: string): Promise<{ notes: AiNote[]; stats: NoteStats }> {
  const stats: NoteStats = { files: 0, passages: 0, secret: 0, tooBig: 0 };
  const notes: AiNote[] = [];
  for (const f of await find(home)) {
    const path = join(home, f.rel);
    const st = await statOrNull(path);
    if (!st?.isFile()) continue;
    if (st.size > NOTE_FILE_BYTES) {
      stats.tooBig++;
      continue;
    }
    let md: string;
    try {
      md = await readFile(path, 'utf8');
    } catch {
      // A note that went away or cannot be read is left out.
      continue;
    }
    const { passages, secret } = notePassages(md);
    stats.files++;
    stats.secret += secret;
    stats.passages += passages.length;
    if (passages.length)
      notes.push({ app: f.app, kind: f.kind, file: f.rel, mtime: st.mtimeMs, passages });
  }
  return { notes, stats };
}
