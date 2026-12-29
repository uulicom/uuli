import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { Session } from '#lib/server/live/session.ts';
useThrowawayHome('workflow-continuation', { scan: true });
const sessions = await import('#lib/server/live/session.ts');
const work = await import('#lib/server/live/worktree.ts');
const previews = await import('#lib/server/live/dev-server.ts');
const paths = new Map<string, Session>();
const urls: {
  chat: string;
  session: string;
  port: number;
  ready: boolean;
  service: string;
  launchUrl: string;
}[] = [];
mock.module('#lib/server/live/session.ts', {
  exports: { ...sessions, sessionOf: (chat: string) => paths.get(chat) ?? null }
});
mock.module('#lib/server/live/worktree.ts', {
  exports: {
    ...work,
    workflowChanges: async () => ({ commits: [], changedFiles: [{ path: 'theme.css' }] })
  }
});
mock.module('#lib/server/live/dev-server.ts', {
  exports: { ...previews, previewRows: () => urls }
});
const { team } = await import('./worker-fixture.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { collectReceipt } = await import('#lib/server/workflows/observed.ts');
const { withSnapshot } = await import('#lib/server/workflows/runner.ts');

test('receipt includes only fresh local previews for this team and shared checkout', async (t) => {
  const a = await team(t, ['running', 'completed', 'completed']);
  const b = await team(t, ['completed']);
  const [one, two, three] = a.rows;
  const child = one.child_chat_id!;
  workers.set(child, { task: one, run: a.run });
  const entry = (
    chat: string,
    folder: string,
    port: number,
    ready = true,
    launchUrl = '/fixture',
    session = chat
  ) => {
    paths.set(chat, { id: chat, chat, folder, worktree: { folder } } as Session);
    urls.push({ chat, session, port, ready, service: 'Preview', launchUrl });
  };
  entry(child, '/draft', 4602);
  entry(two.child_chat_id!, '/draft', 4602);
  entry(two.child_chat_id!, '/draft', 4603, false);
  entry(two.child_chat_id!, '/draft', 4604, true, '/fixture', 'expired');
  entry(two.child_chat_id!, '/draft', 4605, true, 'https://outside.example');
  entry(three.child_chat_id!, '/other', 4606);
  entry(b.rows[0].child_chat_id!, '/draft', 4607);
  const session = paths.get(child)!;
  const result = receipt('Review complete.');
  await collectReceipt(child, session, result);
  assert.deepEqual(result.previewUrls, [{ name: 'Preview', url: 'http://127.0.0.1:4602/fixture' }]);
  assert.deepEqual(result.changedFiles, [{ path: 'theme.css' }]);
  const stale = receipt('Old session.');
  await collectReceipt(child, { ...session, id: 'expired' }, stale);
  assert.deepEqual(stale.previewUrls, []);
  assert.deepEqual(stale.changedFiles, []);
});

test('Git snapshots carry the actual changed paths through rework, including binary files and lockfiles', () => {
  const result = receipt('Ready.');
  result.changedFiles = [{ path: 'old.css' }];
  const snapshot = {
    branch: 'uuli/theme',
    worktreePath: '/theme',
    commit: '1'.repeat(40),
    diffStats: { files: ['logo.png', 'yarn.lock'], binary: ['logo.png'], added: 2, removed: 1 }
  };
  withSnapshot(result, snapshot);
  withSnapshot(result, snapshot);
  assert.deepEqual(result.changedFiles, [{ path: 'logo.png' }, { path: 'yarn.lock' }]);
  assert.equal(result.commits.length, 1);
  assert.equal(result.commits[0].sha, snapshot.commit);
  assert.equal(result.branch, snapshot.branch);
});
