// Files and folders an AI writes: instruction files and memory. No reader that walks the user's
// folders opens them, and each takes the names from here. One exception: with "Learn
// from my AI sessions" on, `sessions/notes.ts` reads the user's own ones in their AI config
// folders, and only those (never a repo's, which someone else may have written).
import { isAbsolute, relative, sep } from 'node:path';

/** AI instruction and memory files, by lowercased file name. */
export const AI_FILES = new Set(['claude.md', 'agents.md', 'memory.md', 'gemini.md']);
/** Folders an AI keeps its memory in, by lowercased folder name. */
export const AI_FOLDERS = new Set(['memory', 'memories']);

/** True when the file is an AI instruction or memory file, or sits in an AI memory folder. */
export function aiWritten(path: string): boolean {
  const segments = path.toLowerCase().split(sep);
  return AI_FILES.has(segments.at(-1) ?? '') || segments.some((segment) => AI_FOLDERS.has(segment));
}

/**
 * True when `path` is inside one of `folders` (or is one): a folder set to "Titles and dates only",
 * whose files are listed by name and date but never opened. Both sides are absolute paths.
 */
export function inTitlesOnly(path: string, folders: readonly string[] | undefined): boolean {
  if (!folders?.length) return false;
  return folders.some((root) => {
    const rel = relative(root, path);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
}
