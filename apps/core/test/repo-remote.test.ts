import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { RemoteQuery } from '#lib/server/live/repo-remote.ts';

useThrowawayHome('repo-remote', { closeMemory: false });
const { remoteQuery, validRemoteQuery } = await import('#lib/server/live/repo-remote.ts');
const repo = 'orchard/maps';
const sha = 'a'.repeat(40);
const old = 'b'.repeat(40);
const pull = {
  number: 12,
  state: 'open',
  base: repo,
  source: repo,
  target: 'main',
  branch: 'fix/path',
  sha
};

function transport() {
  const calls: string[] = [];
  let allowed = true;
  let head = sha;
  const io = {
    current: async () => allowed,
    get: async (path: string): Promise<unknown> => {
      calls.push(path);
      if (path === 'repos/' + repo) return { full_name: repo, default_branch: 'main' };
      if (path === 'repos/' + repo + '/pulls/12') return { ...pull, sha: head };
      if (path === 'repos/' + repo + '/git/ref/heads/main')
        return { ref: 'refs/heads/main', sha: head, type: 'commit' };
      throw Error();
    },
    local: async (ref: string) => {
      calls.push(ref);
      return ref === 'HEAD' ? sha : old;
    },
    fetchCommit: async (id: string) => {
      calls.push('fetch ' + id);
      return id;
    }
  };
  return { calls, io, revoke: () => (allowed = false), move: () => (head = old) };
}

test('live status labels stale tracking independently from checkout and never fetches', async () => {
  const { io, calls } = transport();
  assert.deepEqual(await remoteQuery(repo, { action: 'remote_status' }, io), {
    repo,
    branch: 'main',
    sha,
    checkout: sha,
    tracking: old,
    trackingState: 'stale'
  });
  assert.deepEqual(calls, [
    'repos/orchard/maps',
    'repos/orchard/maps/git/ref/heads/main',
    'HEAD',
    'refs/remotes/origin/main'
  ]);
  assert.deepEqual(await remoteQuery(repo, { action: 'resolve', branch: 'main' }, io), {
    repo,
    branch: 'main',
    sha
  });
});

test('only bounded, unambiguous selectors reach the approved origin', async () => {
  const { io, calls } = transport();
  for (const branch of [
    '-u',
    'a:b',
    'HEAD',
    'refs/heads/main',
    'a/../b',
    '.hidden',
    'a.lock',
    'https://example.invalid',
    'a?b',
    'x*',
    'main;echo',
    'main\n',
    'a%2Fb',
    'a//b'
  ]) {
    await assert.rejects(remoteQuery(repo, { action: 'resolve', branch }, io));
  }
  for (const q of [
    { action: 'fetch', number: 12 },
    { action: 'fetch', branch: 'main', expectedSha: sha.slice(0, 12) },
    { action: 'fetch', branch: 'main', number: 12, expectedSha: sha },
    { action: 'open_pulls', page: 1001 },
    { action: 'resolve', number: -1 },
    { action: 'resolve', number: 1.1 },
    { action: 'resolve' },
    { action: 'push' }
  ])
    assert.equal(validRemoteQuery(q as RemoteQuery), false);
  await assert.rejects(remoteQuery('orchard/maps/extra', { action: 'branches' }, io));
  assert.deepEqual(calls, []);
});

test('denial and revocation stop before network or download', async () => {
  const { io, calls, revoke } = transport();
  revoke();
  await assert.rejects(remoteQuery(repo, { action: 'branches' }, io));
  assert.deepEqual(calls, []);
  const next = transport();
  const get = next.io.get;
  next.io.get = async (path) => {
    const result = await get(path);
    if (path.endsWith('/12')) next.revoke();
    return result;
  };
  await assert.rejects(
    remoteQuery(repo, { action: 'fetch', number: 12, expectedSha: sha }, next.io)
  );
  assert.equal(next.calls.length, 2);
});

test('branch and PR downloads pin the exact object and reject moving heads', async () => {
  for (const selector of [{ branch: 'main' }, { number: 12 }]) {
    const q = { action: 'fetch' as const, ...selector, expectedSha: sha };
    const before = transport();
    before.move();
    assert.deepEqual(await remoteQuery(repo, q, before.io), { moved: true });
    assert.equal(before.calls.length, 2);
    const during = transport();
    const fetchCommit = during.io.fetchCommit;
    during.io.fetchCommit = async (id) => {
      during.move();
      return fetchCommit(id);
    };
    assert.deepEqual(await remoteQuery(repo, q, during.io), { moved: true });
    assert.equal(during.calls[2], 'fetch ' + sha);
    const good = transport();
    const result = await remoteQuery(repo, q, good.io);
    assert.ok('fetched' in result && result.fetched && result.sha === sha);
    assert.equal(good.calls[1], good.calls[3]);
    good.io.fetchCommit = async () => old;
    await assert.rejects(remoteQuery(repo, q, good.io));
  }
});

test('fork, closed, mismatched and redirected responses cannot select a download', async () => {
  for (const change of [
    { state: 'closed' },
    { source: 'foreign/maps' },
    { base: 'foreign/maps' },
    { number: 13 },
    { sha: 'abc' }
  ]) {
    const { io, calls } = transport();
    const get = io.get;
    io.get = async (path) => (path.endsWith('/12') ? { ...pull, ...change } : get(path));
    await assert.rejects(remoteQuery(repo, { action: 'fetch', number: 12, expectedSha: sha }, io));
    assert.deepEqual(calls, ['repos/' + repo]);
  }
  const { io } = transport();
  io.get = async () => ({ full_name: 'foreign/maps' });
  await assert.rejects(remoteQuery(repo, { action: 'branches' }, io));
});

test('list pages return only safe fields, even when the provider returns more', async () => {
  const { io } = transport();
  const get = io.get;
  const secret = 'ghp' + '_fictionalExample123';
  const extra = { title: secret, body: 'private prose', url: 'https://user:pass@example.invalid' };
  io.get = async (path) => {
    if (path.endsWith('/pulls?state=open&per_page=50&page=2'))
      return [
        { ...pull, ...extra },
        { ...pull, number: 14, source: 'other/maps', branch: secret }
      ];
    if (path.endsWith('/branches?per_page=50&page=2'))
      return [
        { name: secret, sha, ...extra },
        { name: 'fix/path', sha }
      ];
    return get(path);
  };
  for (const action of ['branches', 'open_pulls'] as const) {
    const result = await remoteQuery(repo, { action, page: 2 }, io);
    assert.ok('items' in result && result.items.length === 2);
    assert.match(JSON.stringify(result), /fix\/path/);
    assert.doesNotMatch(
      JSON.stringify(result),
      /fictionalExample|private prose|user:pass|other\/maps/
    );
  }
});
