// The repo item counts the lines your own commits changed and where. Fixture repos
// are built in a temp home with fixed identities; the machine's git identity and
// global config never reach them.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { findGit, gitScanner } from '../src/scanners/git.ts';
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const YOU = { name: 'Test Author', email: 'test@example.com' };
const OTHER = { name: 'Other Person', email: 'other@example.com' };
let home: string;
let cleanup: () => void;
let git: string;

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete e.GIT_CONFIG_GLOBAL;
  return e;
};

function gitIn(repo: string, args: string[], who = YOU, daysAgo = 5) {
  const date = new Date(NOW.getTime() - daysAgo * DAY).toISOString();
  execFileSync(git, ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, ...args], {
    cwd: repo,
    env: {
      ...env(),
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date
    }
  });
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

function commit(repo: string, files: Record<string, string | Buffer>, who = YOU, daysAgo = 5) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
  gitIn(repo, ['add', '-A'], who, daysAgo);
  gitIn(repo, ['commit', '-q', '-m', 'Work on it'], who, daysAgo);
}

function newRepo(name: string): string {
  const repo = join(home, 'code', name);
  mkdirSync(repo, { recursive: true });
  gitIn(repo, ['init', '-q', '-b', 'main']);
  // Git's own upkeep off, so no git process still writes in the home once the setup is done.
  gitIn(repo, ['config', 'maintenance.auto', 'false']);
  gitIn(repo, ['config', 'gc.auto', '0']);
  return repo;
}

let items: RawItem[];
const repoItem = (name: string) => {
  const item = items.find((i) => i.kind === 'repo' && i.label === name);
  assert.ok(item, `a repo item for ${name}`);
  return item;
};

before(async () => {
  ({ home, cleanup } = tempHome());
  const found = await findGit();
  assert.ok(found, 'git must be installed to run these tests');
  git = found;
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  delete process.env.GIT_CONFIG_GLOBAL;
  writeFileSync(
    join(home, '.gitconfig'),
    `[user]\n\tname = ${YOU.name}\n\temail = ${YOU.email}\n[commit]\n\tgpgsign = false\n`
  );

  // Yours: 10 lines in src and 5 in docs. Someone else's: 100 in src. Then a merge.
  const kiln = newRepo('kiln');
  commit(kiln, { 'src/a.ts': lines(10) }, YOU, 9);
  gitIn(kiln, ['checkout', '-q', '-b', 'side'], YOU, 8);
  commit(kiln, { 'docs/x.md': lines(5) }, YOU, 8);
  gitIn(kiln, ['checkout', '-q', 'main'], YOU, 7);
  commit(kiln, { 'src/b.ts': lines(100) }, OTHER, 7);
  gitIn(kiln, ['merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side'], YOU, 6);

  // A root file, a binary file, your rename of someone else's file across top folders, and a
  // commit made under your name from another email.
  const glaze = newRepo('glaze');
  commit(glaze, { 'lib/old/x.ts': lines(10) }, OTHER, 10);
  commit(glaze, { 'notes.md': lines(3), 'img.bin': Buffer.from([0, 1, 2, 0, 255, 0]) }, YOU, 9);
  mkdirSync(join(glaze, 'pkg'));
  gitIn(glaze, ['mv', 'lib/old/x.ts', 'pkg/x.ts'], YOU, 8);
  commit(glaze, { 'pkg/x.ts': lines(12) }, YOU, 8);
  commit(glaze, { 'tools/z.sh': lines(4) }, { name: YOU.name, email: 'old@example.org' }, 7);
  commit(glaze, { 'bin/run.sh': lines(1) }, YOU, 6);

  // Nothing of yours in 90 days.
  const kept = newRepo('kept');
  commit(kept, { 'src/c.ts': lines(20) }, OTHER, 6);

  // Yours, but no lines: one binary file.
  const fired = newRepo('fired');
  commit(fired, { 'glaze.bin': Buffer.from([0, 9, 0, 9]) }, YOU, 6);

  items = await gitScanner.run(ctxFor(home, [join(home, 'code')], NOW));
});

after(() => cleanup());

test('a repo counts the lines you changed and where, leaving out merges and other people', () => {
  const kiln = repoItem('kiln');
  assert.equal(kiln.facts?.linesAdded90d, 15);
  assert.equal(kiln.facts?.linesRemoved90d, 0);
  assert.equal(kiln.facts?.topFolders, 'src, docs');
  assert.match(kiln.text, /15 lines changed, most in src, docs\.$/);
});

test('a rename counts on its new path, a root file is its own folder, a binary file counts no lines', () => {
  const glaze = repoItem('glaze');
  // notes.md 3, pkg 2 (the lines the rename added), bin 1; lib was someone else's.
  // A same-name commit from another, non-no-reply email is not yours, so tools counts none.
  assert.equal(glaze.facts?.linesAdded90d, 6);
  assert.equal(glaze.facts?.topFolders, 'notes.md, pkg, bin');
  assert.match(glaze.text, /6 lines changed, most in notes\.md, pkg, bin\.$/);
});

test('a repo with none of your commits, or none of your lines, reads as before', () => {
  const kept = repoItem('kept');
  assert.deepEqual(Object.keys(kept.facts ?? {}), ['commits90d', 'lastCommit']);
  assert.match(kept.text, /^kept: no commits by you in the last 90 days, last commit [\d-]+\.$/);
  const fired = repoItem('fired');
  assert.deepEqual(Object.keys(fired.facts ?? {}), ['commits90d', 'firstCommit', 'lastCommit']);
  assert.match(fired.text, /^fired: 1 commit by you from [\d-]+ to [\d-]+\.$/);
});

test('commit items gain no line counts', () => {
  for (const c of items.filter((i) => i.kind === 'commit')) {
    assert.deepEqual(Object.keys(c.facts ?? {}), ['repo']);
  }
});
