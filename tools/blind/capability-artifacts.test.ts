import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cardReceipts, runProvenance } from './capability-artifacts.ts';

test('records on-screen offers and saved notes without exporting codes, URLs, diffs or draft text', () => {
  const secret = 'private-canary';
  const user = {
    id: 'question',
    role: 'you',
    noted: [{ text: secret, tool: 'add_item', fresh: true, waiting: true }]
  };
  const answer = {
    id: 'answer',
    role: 'uuli',
    sets: [
      {
        id: 's',
        mode: 'ask',
        code: secret,
        asks: [{ path: secret }],
        items: [
          {
            id: 'i',
            kind: 'create',
            state: 'waiting',
            folder: secret,
            diff: secret,
            source: secret,
            doc: { bytes: 820, pages: 1, name: secret }
          }
        ]
      }
    ],
    rules: [{ phrase: secret }],
    trail: {
      steps: [{ detail: secret }],
      drafts: [{ n: 1, as: 'email', text: secret, to: secret }],
      readAsks: [{ kind: 'outside', path: secret }]
    }
  };
  const messages = [user, answer] as unknown as Parameters<typeof cardReceipts>[0];
  const receipts = cardReceipts(messages, messages[1]);
  assert.doesNotMatch(JSON.stringify(receipts), /private-canary/);
  assert.deepEqual(receipts.sets[0], {
    id: 's',
    mode: 'ask',
    folderApprovals: 1,
    items: [{ id: 'i', kind: 'create', state: 'waiting', needsFolder: true, bytes: 820, pages: 1 }]
  });
  assert.equal(receipts.notes[0].waiting, true);
  assert.equal(receipts.ruleCards, 1);
  assert.equal(receipts.drafts[0].as, 'email');
  assert.equal(receipts.readAsks[0].kind, 'outside');
});

test('fingerprints staged, unstaged, untracked and removed source independently from the actual build', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'uuli-run-provenance-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const repo = join(temp, 'repo');
  const build = join(temp, 'build');
  mkdirSync(repo);
  mkdirSync(build);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo });
  git('init', '--quiet');
  writeFileSync(join(repo, 'tracked'), 'original');
  git('add', 'tracked');
  git(
    '-c',
    'user.name=Audit',
    '-c',
    'user.email=audit@example.test',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '--quiet',
    '-m',
    'fixture'
  );
  writeFileSync(join(build, 'server.js'), 'first build');
  const read = () => runProvenance(repo, build);
  const clean = read();
  assert.equal(clean.modified, false);
  assert.deepEqual(read(), clean);
  writeFileSync(join(repo, 'tracked'), 'modified');
  const changed = read();
  assert.equal(changed.modified, true);
  assert.notEqual(changed.sourceSha256, clean.sourceSha256);
  git('add', 'tracked');
  assert.deepEqual(read(), changed);
  writeFileSync(join(repo, 'new'), 'untracked');
  const added = read();
  assert.notEqual(added.sourceSha256, changed.sourceSha256);
  rmSync(join(repo, 'tracked'));
  assert.notEqual(read().sourceSha256, added.sourceSha256);
  assert.equal(read().buildSha256, clean.buildSha256);
  const beforeBuild = read();
  writeFileSync(join(build, 'server.js'), 'second build');
  assert.notEqual(read().buildSha256, beforeBuild.buildSha256);
  assert.equal(read().sourceSha256, beforeBuild.sourceSha256);
});
