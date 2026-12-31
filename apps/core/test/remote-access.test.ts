import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, realpathSync } from 'node:fs';
import type { LiveTurn } from '#lib/server/live/turn.ts';
import type { Worker } from '#lib/server/workflows/active.ts';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('remote-access', { scan: true }), 'home'));
const source = join(home, 'Orchard');
const project = join(home, 'Copy');
const common = join(source, '.git');
mkdirSync(join(common, 'objects'), { recursive: true });
mkdirSync(project);
const agent = { cli: 'codex' as const };
const access = {
  agent,
  liveReads: true,
  liveWrites: true,
  aiReadsText: true,
  folders: [],
  sources: {}
};
const repo = 'orchard/maps';
const sha = 'a'.repeat(40);
let origin = repo;
let approval = () => false;
let cards = 0;
const sent: string[] = [];
const downloads: string[] = [];
const controller = new AbortController();
const session = {
  chat: 'child',
  id: 'step',
  folder: project,
  worktree: { source, common, folder: project, branch: 'uuli/test' }
};
const grant = {
  signal: controller.signal,
  mode: 'auto',
  permissions: { parent: 'parent', envelope: { project: source, posture: 'auto_worktree' } }
};
const worker = {
  task: { stage_id: 'build', stage_attempt: 1 },
  turnSession: session.id,
  run: { parent_chat_id: 'parent', stages: [{ envelope: { project: { path: source } } }] }
} as Worker;

const gh = await import('#lib/server/live/github.ts');
mock.module('#lib/server/live/github.ts', {
  exports: {
    ...gh,
    origin: async () => origin,
    forgeOutput: async (tool: string, args: string[]) => {
      assert.equal(tool, 'gh');
      assert.equal(args[0], 'api');
      sent.push(args[1]);
      if (args[1] === 'repos/' + repo)
        return JSON.stringify({ full_name: repo, default_branch: 'main' });
      if (args[1].endsWith('/heads/main'))
        return JSON.stringify({ ref: 'refs/heads/main', type: 'commit', sha });
      if (args[1].endsWith('/pulls/14'))
        return JSON.stringify({
          number: 14,
          state: 'open',
          base: repo,
          target: 'main',
          source: repo,
          branch: 'fruit',
          sha
        });
      throw Error('private provider output');
    },
    fetchCommit: async (dir: string, name: string, commit: string) => {
      assert.equal(dir, common);
      assert.equal(name, repo);
      downloads.push(commit);
      return commit;
    }
  }
});
const profile = await import('#lib/server/live/github-profile.ts');
mock.module('#lib/server/live/github-profile.ts', {
  exports: {
    ...profile,
    githubLogin: async (chat: string) => {
      assert.equal(chat, 'parent');
      return 'garden';
    },
    withGithubLogin: async (login: string, _: unknown, fn: () => Promise<unknown>) => {
      assert.equal(login, 'garden');
      return fn();
    }
  }
});
const watch = await import('#lib/server/live/pull-watch.ts');
mock.module('#lib/server/live/pull-watch.ts', {
  exports: { ...watch, githubLedger: async (_: number, fn: () => Promise<unknown>) => fn() }
});
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const sessions = await import('#lib/server/live/session.ts');
mock.module('#lib/server/live/session.ts', {
  exports: { ...sessions, sessionOf: (chat: string) => (chat === 'child' ? session : null) }
});
const work = await import('#lib/server/live/worktree.ts');
mock.module('#lib/server/live/worktree.ts', {
  exports: {
    ...work,
    commonDir: (path: string) => (path === project ? common : work.commonDir(path)),
    inspectProjectGit: async (folder: string, dir: string, args: string[]) => {
      assert.equal(folder, source);
      assert.equal(dir, common);
      assert.equal(args.at(-1), sha + '^{commit}');
      return sha;
    }
  }
});
const grants = await import('#lib/server/live/worker-grants.ts');
mock.module('#lib/server/live/worker-grants.ts', {
  exports: { ...grants, activeWorkerGrant: () => grant }
});
const refs = await import('#lib/server/workflows/references.ts');
mock.module('#lib/server/workflows/references.ts', {
  exports: { ...refs, teamAccess: async () => true }
});
const permits = await import('#lib/server/ai/permits.ts');
mock.module('#lib/server/ai/permits.ts', {
  exports: {
    ...permits,
    askLocal: async (call: { chat: string; once: boolean }, local: { repository: boolean }) => {
      assert.equal(call.chat, 'parent');
      assert.ok(call.once && local.repository);
      cards++;
      return approval();
    }
  }
});
const { remoteAccess } = await import('#lib/server/live/remote-access.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { memory } = await import('@uuli/memory');
const signal = new AbortController().signal;
const parent = {
  project: source,
  chat: 'parent',
  write: { chat: 'parent' },
  tools: { files: true },
  agent,
  signal
} as LiveTurn;

test('denied, reassigned and changed origins never reach GitHub', async () => {
  const mem = await memory();
  await mem.setSetting('access', access);
  await mem.setSetting('chat-project:parent', '~/Orchard');
  const status = () => remoteAccess(parent, { action: 'remote_status' }, signal);
  assert.ok((await status()).refused);
  assert.equal(cards, 1);
  const fetch = { action: 'fetch' as const, branch: 'main', expectedSha: sha };
  assert.ok((await remoteAccess(parent, fetch, signal)).refused);
  assert.equal(cards, 1);
  assert.deepEqual(downloads, []);
  approval = () => {
    origin = 'other/maps';
    return true;
  };
  assert.ok((await status()).refused);
  assert.equal(cards, 2);
  origin = repo;
  await mem.setSetting('chat-project:parent', '~/Copy');
  assert.ok((await status()).refused);
  assert.equal(cards, 2);
  assert.deepEqual(sent, []);
  await mem.setSetting('chat-project:parent', '~/Orchard');
  approval = () => true;
  const result = await remoteAccess(parent, { action: 'resolve', branch: 'main' }, signal);
  assert.equal(result.actionOutcome, 'read');
  assert.ok(result.lines[0].passage?.passage.includes(sha));
  const failure = await remoteAccess(parent, { action: 'branches' }, signal);
  assert.ok(failure.failed);
  assert.doesNotMatch(JSON.stringify(failure), /private provider output/);
});

test('worker MCP exposes only the restricted catalog and cannot publish', async (t) => {
  if (!(await import('@uuli/platform')).available('live-commands')) return t.skip('Mac catalog');
  await (await memory()).setSetting('access', access);
  const turn = openTurn({ chat: 'child', agent, access, firstLine: 1, now: new Date() })!;
  turn.handoff = true;
  turn.teamWorker = worker;
  turn.project = project;
  turn.write!.session = session as import('#lib/server/live/session.ts').Session;
  workers.set('child', worker);
  t.after(() => {
    workers.delete('child');
    closeTurn(turn);
  });
  const rpc = async (method: string, params?: object) => {
    const res = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      })
    );
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };
  const tools = (await rpc('tools/list')).tools;
  const schema = tools.find((tool: { name: string }) => tool.name === 'pull_request').inputSchema;
  assert.deepEqual(schema.properties.action.enum, [
    'remote_status',
    'branches',
    'open_pulls',
    'resolve',
    'fetch'
  ]);
  assert.ok(!schema.properties.command && !schema.properties.url && !schema.properties.path);
  const before = cards;
  const result = await rpc('tools/call', {
    name: 'pull_request',
    arguments: { action: 'open', title: 'garden' }
  });
  assert.ok(result.isError);
  assert.equal(cards, before);
  approval = () => true;
  const read = await rpc('tools/call', {
    name: 'pull_request',
    arguments: { action: 'resolve', branch: 'main' }
  });
  assert.ok(!read.isError, JSON.stringify(read));
  assert.equal(read._meta['uuli/outcome'], 'read');
  assert.ok(read.content[0].text.includes(sha));
  assert.match(read.content[0].text, /their_words/);
  assert.equal(cards, before + 1);
  const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
  const compact = (await localCatalog(turn, true))!;
  assert.ok(compact.spec.tools.some((tool) => tool.name === 'pull_request'));
  assert.ok(
    (await compact.call('pull_request', { action: 'checkout', number: 12 }, signal)).isError
  );
  assert.equal(cards, before + 1);

  // Use the evidence recorded by the live tool, without constructing a receipt in the test.
  const { selectRevision } = await import('#lib/server/workflows/git-handoff.ts');
  const branch = { kind: 'remote', branch: 'main', sha } as const;
  const pin = await selectRevision(source, branch, 'parent');
  assert.equal(pin.repo, repo);
  assert.equal(pin.parent, 'parent');
  assert.deepEqual(pin.selection, branch);
  await assert.rejects(selectRevision(source, branch, 'child'), { code: 'permission_denied' });
  origin = 'other/maps';
  await assert.rejects(selectRevision(source, branch, 'parent'), { code: 'permission_denied' });
  origin = repo;

  await (await memory()).setSetting('access', { ...access, liveInstalls: true });
  const pull = { kind: 'pull', number: 14, sha } as const;
  const fetch = () =>
    rpc('tools/call', {
      name: 'pull_request',
      arguments: { action: 'fetch', number: pull.number, expectedSha: sha }
    });
  await assert.rejects(selectRevision(source, pull, 'parent'), { code: 'permission_denied' });
  const fetched = await fetch();
  assert.ok(!fetched.isError, JSON.stringify(fetched));
  assert.deepEqual(downloads, [sha]);
  downloads.length = 0;
  assert.deepEqual((await selectRevision(source, pull, 'parent')).selection, pull);
  approval = () => false;
  assert.ok((await fetch()).isError);
  await assert.rejects(selectRevision(source, pull, 'parent'), { code: 'permission_denied' });
});

test('only the active worker on the approved project can request an exact download', async (t) => {
  await (await memory()).setSetting('access', { ...access, liveInstalls: true });
  approval = () => true;
  const child = {
    ...parent,
    chat: 'child',
    handoff: true,
    teamWorker: worker,
    project,
    write: { chat: 'child', session }
  } as LiveTurn;
  const fetch = () =>
    remoteAccess(child, { action: 'fetch', branch: 'main', expectedSha: sha }, signal);
  assert.ok((await fetch()).refused);
  workers.set('child', worker);
  t.after(() => {
    workers.delete('child');
  });
  grant.permissions.envelope.project = project;
  assert.ok((await fetch()).refused);
  grant.permissions.envelope.project = source;
  grant.mode = 'plan';
  assert.ok((await fetch()).refused);
  grant.mode = 'auto';
  assert.deepEqual(downloads, []);
  assert.equal((await fetch()).actionOutcome, 'changed');
  assert.deepEqual(downloads, [sha]);
  child.mode = 'auto';
  const beforeAuto = cards;
  approval = () => false;
  assert.equal(
    (await remoteAccess(child, { action: 'resolve', branch: 'main' }, signal)).actionOutcome,
    'read'
  );
  assert.equal((await fetch()).actionOutcome, 'changed');
  assert.equal(cards, beforeAuto);
  assert.deepEqual(downloads.splice(1), [sha]);
  child.mode = 'ask';
  approval = () => {
    controller.abort();
    return true;
  };
  assert.ok((await fetch()).refused);
  assert.deepEqual(downloads, [sha]);
});
