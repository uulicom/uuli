// Files an AI writes are never opened: the document picker skips AI instruction files and
// anything in an AI memory folder. Every path below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickDocuments, type FoundFile } from '../src/scanners/files.ts';

const found = (path: string): FoundFile => {
  const name = path.split('/').pop() ?? '';
  return {
    path,
    folder: path.slice(0, path.lastIndexOf('/')),
    name,
    ext: name.split('.').pop() ?? '',
    bytes: 10,
    at: 1,
    mtime: 1,
    site: null,
    inRepo: false,
    bundle: false
  };
};

const picked = (paths: string[]) =>
  pickDocuments(paths.map(found))
    .map((f) => f.name)
    .sort();

test('documents never include an AI instruction file or a file in a memory folder', () => {
  assert.deepEqual(
    picked([
      '/h/Documents/CLAUDE.md',
      '/h/Documents/AGENTS.md',
      '/h/Documents/MEMORY.md',
      '/h/Documents/GEMINI.md',
      '/h/Documents/memory/notes.md',
      '/h/Documents/Memories/log.txt',
      '/h/Documents/plan.md'
    ]),
    ['plan.md']
  );
});

test('a document whose name only mentions an AI word is still read', () => {
  assert.deepEqual(
    picked([
      '/h/Documents/claude-notes.md',
      '/h/Documents/memory-lane.md',
      '/h/Documents/Memory Box/trip.txt'
    ]),
    ['claude-notes.md', 'memory-lane.md', 'trip.txt']
  );
});
