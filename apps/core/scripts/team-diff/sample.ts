// Invented files and one invented diff.
import type { MergeReview } from '../../src/lib/chats/merge-review.ts';

const many = Array.from({ length: 40 }, (_, i) => ({
  path: `src/plants/plant-${i + 1}.ts`,
  added: i + 1,
  removed: i % 4
}));
export const files = [
  { path: 'src/search.ts', added: 3, removed: 3 },
  { path: 'src/search.test.ts', added: 14, removed: 0 },
  { path: 'src/notes/a-note-with-a-very-long-name-that-will-not-fit.ts', added: 2, removed: 1 },
  ...many,
  { path: 'docs/guide/start.md', added: 5, removed: 0 },
  { path: 'README.md', added: 2, removed: 0 },
  { path: 'CHANGELOG.md', added: 1, removed: 0 }
];
const body = Array.from({ length: 80 }, (_, i) => ` const row${i} = ${i};`).join('\n');
// The same file changed twice, with one version already chosen.
export const review: MergeReview = {
  task: 'conflict',
  state: 'conflict',
  token: 'one',
  project: 'Fieldnotes',
  worker: 'search',
  files: [
    {
      path: 'src/search.ts',
      kind: 'both',
      own: true,
      choice: 'mine',
      edited: false,
      hash: 'a'
    }
  ],
  edited: [],
  moved: [],
  held: [],
  changedFiles: files
};
export const patch = `@@ -1,90 +1,90 @@
 export function search(notes, input) {
-  const limit = 20;
+  const limit = 50;
-  const text = note.title;
+  const text = note.title + note.body;
 }
${body}`;
export const newerPatch = patch.replace('limit = 50', 'limit = 75');
export const longPatch = `@@ -1,3 +1,3 @@
 export const before = 1;
-export const note = 'short';
+export const note = '${'a very long line '.repeat(40)}end';
 export const after = 2;`;

const long = files[2].path;
// The same conflict, in a file whose line is far wider than its column.
export const longReview: MergeReview = {
  ...review,
  task: 'long',
  files: [{ ...review.files[0], path: long }]
};
