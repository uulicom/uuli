import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const dir = useThrowawayHome('git-outside', { scan: true, closeMemory: true });
const repo = join(dir, 'home', 'sample');
const { repoHistory } = await import('../src/lib/server/live/repo.ts');
let decide = () => false;
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true, askMacCommand: async () => decide() }
});
const { gitArgs, gitAction } = await import('../src/lib/server/live/git-action.ts');
const access = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true
};
test('local Git inspection without a session', async () => {
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd: repo
    })
      .toString()
      .trim();
  git('init', '-b', 'main');
  const file = 'sample.txt';
  writeFileSync(join(repo, file), 'first\n');
  git('add', file);
  git('commit', '-m', 'base');
  git('tag', 'base');
  git('switch', '-c', 'topic');
  writeFileSync(join(repo, file), 'second\n');
  git('commit', '-am', 'special [topic]');
  git('update-ref', 'refs/remotes/origin/main', 'topic');
  git('switch', 'main');
  const read = async (
    what: Parameters<typeof repoHistory>[1],
    options: Parameters<typeof repoHistory>[5] = {}
  ) => {
    const r = await repoHistory(repo, what, undefined, 30, access, options);
    return r.lines.map((l) => l.passage?.passage).join('\n') || r.notes.join('\n');
  };
  assert.match(await read('log', { query: '[topic]', allRefs: true }), /special/);
  assert.doesNotMatch(await read('log', { query: '[topic]' }), /special/);
  assert.match(await read('merged', { ref: 'topic', target: 'main' }), /not an ancestor/);
  assert.match(await read('merged', { ref: 'base', target: 'topic' }), /is an ancestor/);
  assert.match(await read('merged', { ref: 'topic', target: 'origin/main' }), /is an ancestor/);
  assert.equal(await read('resolve'), git('rev-parse', 'HEAD'));
  assert.equal(await read('resolve', { ref: 'origin/main' }), git('rev-parse', 'topic'));
  assert.match(await read('resolve', { ref: 'absent' }), /Unknown local revision/);
  assert.match(await read('branches', { ref: 'topic' }), /topic/);
  assert.match(await read('tags'), /base/);
  assert.match(await read('worktrees'), /main/);
  assert.match(await read('show', { ref: 'topic', file }), /second/);
  assert.match(await read('diff', { ref: 'main', target: 'topic', file }), /second/);
  assert.match(await read('blame', { file }), /first/);
  assert.match(await read('diff', { file: '../other' }), /repo-relative/);
  assert.match(await read('show', { ref: '--help' }), /branch, tag/);
  assert.match(await read('show', { file: '.git/config' }), /outside/);
  assert.equal(
    (await repoHistory(repo, 'show', undefined, 30, { ...access, titlesOnly: [repo] })).lines
      .length,
    0
  );
});
test('one-operation arguments only and no action without permission', async () => {
  const because = 'please create a branch';
  for (const branch of [
    '--force',
    '../other',
    'main:elsewhere',
    'x;echo',
    'refs/heads/unrelated'
  ]) {
    assert.equal(gitArgs({ action: 'push', branch, because }), null);
  }
  assert.deepEqual(gitArgs({ action: 'merge', branch: 'topic', because }), [
    'merge',
    '--ff-only',
    '--',
    'topic'
  ]);
  assert.equal(gitArgs({ action: 'commit', message: '', because }), null);
  const result = await gitAction(
    { project: repo } as Parameters<typeof gitAction>[0],
    { action: 'branch', branch: 'test', because },
    new AbortController().signal
  );
  assert.match(result.notes.join(' '), /Nothing ran/);
});

test('explicit approval is single-use and a changed index invalidates it', async () => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  await mem.setSetting('access', { ...access, liveWrites: true });
  await mem.setSetting('chat-project:test', '~/approval');
  const cwd = join(realpathSync(dir), 'home', 'approval');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd
    })
      .toString()
      .trim();
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'base');
  const because = 'create branch sample';
  const attempt = () =>
    gitAction(
      {
        agent: access.agent,
        project: cwd,
        write: { chat: 'test', typed: because },
        signal: new AbortController().signal
      } as Parameters<typeof gitAction>[0],
      { action: 'branch', branch: 'sample', because },
      new AbortController().signal
    );
  let asks = 0;
  decide = () => {
    asks++;
    return false;
  };
  assert.match((await attempt()).notes.join(' '), /not approved/);
  assert.equal(git('branch', '--list', 'sample'), '');
  decide = () => {
    asks++;
    writeFileSync(join(cwd, 'change.txt'), 'changed');
    git('add', 'change.txt');
    return true;
  };
  assert.match((await attempt()).notes.join(' '), /state changed/);
  assert.equal(git('branch', '--list', 'sample'), '');
  git('commit', '-m', 'change');
  git('commit', '--allow-empty', '-m', 'same tree');
  git('switch', '--detach', 'HEAD');
  decide = () => {
    asks++;
    git('switch', '--detach', 'HEAD~1');
    return true;
  };
  assert.match((await attempt()).notes.join(' '), /state changed/);
  assert.equal(git('branch', '--list', 'sample'), '');
  git('switch', 'main');
  decide = () => {
    asks++;
    return true;
  };
  const ok = await attempt();
  assert.equal(ok.actionOutcome, 'changed', ok.notes.join(' '));
  assert.equal(git('branch', '--list', 'sample'), 'sample');
  assert.equal(asks, 4);
});
