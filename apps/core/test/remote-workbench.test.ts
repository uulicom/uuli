import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('remote-workbench');
const calls: string[][] = [];
const patch =
  ':100644 100644 123 456 M\0my file.ts\0\0diff --git a/my file.ts b/my file.ts\nindex 123..456 100644\n--- a/my file.ts\n+++ b/my file.ts\n@@ -1 +1 @@\n-blue\n+green\n';
const host = {
  kind: 'ssh' as const,
  key: 'key',
  fingerprint: 'pin',
  alias: 'work',
  folder: '/home/me',
  hostname: 'work.test',
  port: 22
};
const transport = await import('../src/lib/server/hosts/ssh-transport.ts');
mock.module('../src/lib/server/hosts/ssh-transport.ts', {
  namedExports: {
    ...transport,
    remoteCommand: async (chat: string, destination: typeof host, argv: string[]) => {
      assert.equal(chat, 'one');
      assert.equal(destination, host);
      calls.push(argv);
      return {
        code: 0,
        stdout: argv.includes('status')
          ? ' M my file.ts\0?? .env\0?? new.ts\0'
          : argv.includes('diff')
            ? patch
            : ''
      };
    }
  }
});
const { remoteDiff, patchLines } = await import('../src/lib/server/hosts/remote-diff.ts');
test('remote listing reads only from the selected checkout, hides credentials and blocks stale selections', async () => {
  const list = await remoteDiff('one', host, { scope: 'working' });
  assert.ok('files' in list);
  assert.deepEqual(
    list.files.map((f) => f.path),
    ['my file.ts', 'new.ts']
  );
  assert.equal(list.added, 1);
  assert.equal(list.removed, 1);
  const query = {
    scope: 'working' as const,
    path: list.files[0].path,
    revision: list.files[0].revision
  };
  const detail = await remoteDiff('one', host, query);
  assert.ok('lines' in detail);
  assert.deepEqual(
    detail.lines.map((l) => [l.op, l.text]),
    [
      ['-', 'blue'],
      ['+', 'green']
    ]
  );
  await assert.rejects(remoteDiff('one', host, { ...query, revision: 'bad' }));
  await assert.rejects(remoteDiff('one', host, { ...query, path: '../../.ssh/config' }));
  await assert.rejects(remoteDiff('one', host, { scope: 'turn' }));
  assert.ok(calls.every((c) => c[0] === 'git' && c.includes('--literal-pathspecs')));
  assert.ok(!calls.some((c) => c.includes('../../.ssh/config')));
});
test('remote hunks keep the original line numbers', () => {
  const rows = patchLines('@@ -4,1 +4,1 @@\n-blue\n+green\n@@ -20 +20 @@\n ok').lines;
  assert.deepEqual(
    rows.map((l) => [l.old, l.new]),
    [
      [4, null],
      [null, 4],
      [null, null],
      [20, 20]
    ]
  );
});
test('remote launches never forward arbitrary local programs or profile arguments', async () => {
  const { remoteProgram } = await import('../src/lib/server/hosts/remote-agent.ts');
  assert.equal(remoteProgram('acp', 'sh'), undefined);
  assert.equal(remoteProgram('acp', '/bin/cat'), undefined);
  assert.deepEqual(remoteProgram('acp', 'opencode'), ['opencode', 'acp']);
  assert.equal(remoteProgram('codex')?.at(-1), '-');
  assert.ok(remoteProgram('claude')?.includes('dontAsk'));
});
