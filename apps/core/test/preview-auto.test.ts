import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import type { Session } from '../src/lib/server/live/session.ts';
import {
  previewIntent,
  wantsExternalBrowser,
  previewCommand,
  needsManagedCheckout,
  memberCheckoutIntent
} from '../src/lib/server/live/preview-intent.ts';

import {
  existsSync,
  symlinkSync,
  readlinkSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
  rmSync,
  mkdtempSync
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const root = useThrowawayHome('auto-local-preview', { scan: true });
let seen: Record<string, string> | undefined;
let holdReport = false;
const match = await import('../src/lib/server/gate/match.ts');
mock.module('../src/lib/server/gate/match.ts', {
  exports: {
    ...match,
    openMatcher: async (): Promise<import('../src/lib/server/gate/match.ts').Matcher> => {
      const matcher = await match.openMatcher();
      if (holdReport)
        matcher.holds = async (inputs) => inputs.map(() => ({ category: 'test', rule: null }));
      return matcher;
    }
  }
});
const platform = await import('@uuli/platform');
let running = false;
let exitServer: (() => void) | undefined;
let cold = false;
let unauthorized = false;
let failStart = false;
platform.useSecretStore(platform.memorySecrets());
const calls: string[] = [];
let multiple = false;
const onlinePorts = new Set<number>();
const activePorts = new Map<number, Record<string, string> | undefined>();
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    run: async (cmd: string, args: string[]) => {
      if (cmd === '/bin/ps')
        return {
          ok: true,
          stdout: [...activePorts.keys(), 123].map((p) => [p, 1, p].join(' ')).join('\n')
        };
      if (cmd === '/usr/sbin/lsof' && multiple) {
        if (args.includes('-g')) return { ok: true, stdout: '' };
        const port = Number(args.find((arg) => arg.startsWith('-iTCP:'))?.split(':')[1]);
        return {
          ok: true,
          stdout: activePorts.has(port)
            ? 'p' + port + '\ng' + port + '\nn127.0.0.1:' + port + '\n'
            : ''
        };
      }
      if (cmd === '/usr/sbin/lsof')
        return { ok: true, stdout: running ? 'p123\ng123\nn127.0.0.1:4321\n' : '' };
      if (cmd === '/usr/bin/curl') {
        const status = unauthorized ? '401' : cold ? '500' : '200';
        cold = false;
        return { ok: true, stdout: status };
      }
      throw new Error('Unexpected command ' + cmd);
    },
    openApp: async (bundle: string, url: string) => {
      calls.push(bundle + ' ' + url);
      return true;
    },
    openItem: async () => {
      throw new Error('Unexpected default browser');
    }
  }
});
const box = await import('../src/lib/server/live/box.ts');
mock.module('../src/lib/server/live/box.ts', {
  exports: {
    ...box,
    runBoxed: async ({
      preview,
      signal
    }: {
      preview: {
        internet?: boolean;
        port: number;
        portClaim?: import('../src/lib/server/live/preview-ports.ts').PreviewPortClaim;
        variables?: Record<string, string>;
        evidence?: { observe: (chunk: string) => void };
        onGroup: (pid: number) => void;
      };
      signal: AbortSignal;
    }) => {
      if (preview.portClaim) assert.ok(preview.portClaim.handoff(preview.port));
      seen = preview.variables;
      preview.evidence?.observe('SyntaxError: unexpected token at line 42');
      if (preview.variables?.STORE_API_KEY)
        preview.evidence?.observe(' ' + preview.variables.STORE_API_KEY);
      if (failStart)
        return { started: true, code: 1, previewIssue: 'A required dependency is missing.' };
      running = true;
      calls.push('server');
      if (preview.internet) onlinePorts.add(preview.port);
      if (multiple) activePorts.set(preview.port, preview.variables);
      preview.onGroup(multiple ? preview.port : 123);
      return new Promise((resolve) => {
        const finish = (code: number) => {
          onlinePorts.delete(preview.port);
          activePorts.delete(preview.port);
          running = false;
          resolve({ started: true, code });
        };
        exitServer = () => finish(1);
        signal.addEventListener('abort', () => finish(0));
      });
    }
  }
});
let clean = true;
const nativeCalls: string[] = [];
mock.module('../src/lib/server/live/trusted-preview.ts', {
  exports: {
    runTrustedPreview: async (options: Parameters<typeof box.runBoxed>[0]) => {
      nativeCalls.push(options.argv[4]);
      return (await import('../src/lib/server/live/box.ts')).runBoxed(options);
    }
  }
});
const mac = await import('../src/lib/server/live/mac-command.ts');
const trees = await import('../src/lib/server/live/worktree.ts');
const mode = await import('../src/lib/server/live/mode.ts');
let session: Session;
let revision = 'b'.repeat(40);
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/mode.ts', {
  exports: { ...mode, effectiveSession: async () => session }
});
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...trees,
    linked: () => true,
    previewHead: async () => revision,
    cleanPreview: async () => clean,
    unignoredPreviewFile: async () => undefined,
    pristine: async () => true,
    checkoutFetched: async () => true
  }
});
let membership: string | undefined;
let login = '42';
mock.module('../src/lib/server/live/github.ts', {
  exports: {
    origin: async () => 'orchard/maps',
    organizationMember: async (repo: string) => {
      assert.equal(repo, 'orchard/maps');
      return membership;
    },
    account: async () => login,
    verifiedPull: async (_repo: string, n: number, head: string) => n === 829 && head === revision,
    fetchPull: async (_common: string, repo: string, number: number) => {
      calls.push(repo + '#' + number);
      return 'a'.repeat(40);
    }
  }
});
const { idOf, chatChoiceKey } = await import('../src/lib/server/chat-models.ts');
const { memory } = await import('@uuli/memory');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const { createChat } = await import('../src/lib/server/chats.ts');
const { checkoutPull } = await import('../src/lib/server/live/checkout-pull.ts');
const { manageServer, stopPreview, previewOutput, previewActivity, restartFromLogs } =
  await import('../src/lib/server/live/dev-server.ts');
const { requestBrowser, requestPreviewClose } =
  await import('../src/lib/server/live/preview-browser.ts');
const { approvePreview, previewAllowed } =
  await import('../src/lib/server/live/preview-approval.ts');
const prompt =
  'Pull PR #829, install dependencies, start the marketing server on port 4321 and open it in Microsoft Edge.';
const command = 'cd apps/marketing && npm run dev -- --host 127.0.0.1 --port 4321 --strictPort';
test('only direct, unambiguous requests confer preview permissions', () => {
  assert.deepEqual(previewIntent(prompt), {
    pr: 829,
    server: 'start',
    app: 'marketing',
    port: 4321,
    browser: 'Microsoft Edge'
  });
  assert.deepEqual(
    previewIntent(
      'Can you pull PR #829 locally and run the server so I can test out the new site changes Michele made?'
    ),
    { pr: 829, server: 'start' }
  );
  assert.deepEqual(
    previewIntent(
      'Michelle just pushed PR829. Can you get that pulled and up and running and open the page in Microsoft Edge?'
    ),
    { pr: 829, server: 'start', browser: 'Microsoft Edge' }
  );
  assert.deepEqual(previewIntent('Check out https://github.com/Orchard/maps/pull/42'), {
    pr: 42,
    repo: 'orchard/maps'
  });
  assert.deepEqual(previewIntent('Restart the dev server and open it in Edge'), {
    server: 'restart',
    browser: 'Microsoft Edge'
  });
  for (const text of [
    'Open the preview',
    'Open the app',
    'Open in Preview',
    'Open it in preview',
    'Open it in the Uuli Preview pane'
  ])
    assert.deepEqual(previewIntent(text), { browser: 'Uuli Preview' }, text);
  assert.deepEqual(previewIntent('Open the app in my default browser'), { browser: 'Default' });
  assert.deepEqual(previewIntent('Please close the Preview tab.'), { close: true });
  assert.deepEqual(previewIntent('Close Uuli Preview on port 4321'), { close: true, port: 4321 });
  for (const text of [
    'Close the preview if finished',
    'Do not close the preview',
    'Close the preview on port 80',
    'Close the browser',
    'Stop the server',
    'Close it'
  ])
    assert.equal(previewIntent(text), undefined, text);
  assert.equal(wantsExternalBrowser('Open it in Preview instead of my browser'), false);
  assert.equal(wantsExternalBrowser('Open the preview, not in my browser'), false);
  assert.equal(wantsExternalBrowser('Show the demo in Safari please'), true);
  assert.deepEqual(previewIntent('Open it in Edge'), { browser: 'Microsoft Edge' });
  for (const text of [
    'Should I pull PR 829?',
    'Do not pull PR #1',
    'check PR #2',
    'pull PR #1 and pull PR #2',
    'Start the server if safe',
    'Start the server and open it in another browser',
    'Start the server on port 80',
    'pull PR #2\nand run it',
    'open it',
    'Open Edge',
    'run npm ci'
  ])
    assert.equal(previewIntent(text), undefined, text);
  for (const cmd of [
    command,
    'npm exec vite dev --host 127.0.0.1 --port 4321 --strictPort',
    'npm run dev -w @orchard/site',
    'PORT=4321 pnpm dev'
  ])
    assert.ok(previewCommand(cmd, 4321), cmd);
  for (const cmd of [
    'cd ../site && npm run dev',
    'npm run dev &',
    'npm start && npm run deploy',
    'npm run dev -- --host 0.0.0.0',
    'npm run dev --port 4322',
    'PORT=4322 npm start',
    'bash run.sh',
    'npm run dev -- --open',
    'npm run deploy'
  ])
    assert.equal(previewCommand(cmd, 4321), false, cmd);
});

async function setup(cli: 'claude' | 'codex', typed = prompt) {
  const mem = await memory();
  const agent = { cli };
  const profile = idOf(agent);
  const { id: chat } = await createChat({});
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    liveInstalls: true,
    aiReadsText: true
  });
  await mem.setSetting(chatChoiceKey(chat), { profile, mode: 'auto' });
  session = {
    id: chat,
    chat,
    folder: '/tmp/orchard',
    worktree: { branch: 'uuli/orchard-123', folder: '/tmp/orchard', common: '/tmp/git' },
    commandsFine: true,
    fetchesFine: 'yes',
    preset: { mode: 'auto', profile }
  } as Session;
  const signal = AbortSignal.timeout(10000);
  const decisions: string[] = [];
  const turn = {
    chat,
    mode: 'auto',
    agent,
    signal,
    write: {
      chat,
      session,
      typed,
      previewIntent: previewIntent(typed),
      macCommand: { signal, decision: (text: string) => decisions.push(text) }
    }
  } as unknown as LiveTurn;
  return { turn, mem, chat, decisions };
}

for (const cli of ['codex', 'claude'] as const)
  test(
    cli + ' checks out, starts and opens once, with chat decisions and private audit records',
    async () => {
      calls.length = 0;
      const { turn, mem, chat, decisions } = await setup(cli);
      revision = 'a'.repeat(40);
      try {
        const checkout = await checkoutPull(turn, 829);
        assert.equal(checkout.actionOutcome, 'changed', checkout.notes.join(' '));
        const server = await manageServer(turn, { action: 'start', command, port: 4321 });
        assert.equal(server.actionOutcome, 'changed', server.notes.join(' '));
        const open = await requestBrowser(turn, 4321, 'Microsoft Edge');
        assert.equal(open.actionOutcome, 'changed', open.notes.join(' '));
        assert.deepEqual(calls, [
          'orchard/maps#829',
          'server',
          'com.microsoft.edgemac http://127.0.0.1:4321/'
        ]);
        assert.equal(decisions.filter((d) => d.startsWith('Auto approved')).length, 3);
        assert.ok(decisions.some((d) => d.startsWith('Checked out PR #829')));
        assert.equal(permitAsks().length, 0);
        const rows = await mem.db.query(
          "select category from approval_history where chat_id=$1 and provider=$2 and decision='allowed' and scope='request' order by category",
          [chat, cli]
        );
        assert.deepEqual(
          rows.rows.map((r) => r.category),
          ['checkout-pr', 'dev-server', 'open-preview']
        );
        await decline(requestBrowser(turn, 4321, 'Microsoft Edge'), 'open-preview');
        assert.equal(calls.length, 3);
        assert.ok(exitServer);
        exitServer();
        await new Promise((resolve) => setImmediate(resolve));
        for (const port of [4321, undefined]) {
          const result = await manageServer(turn, { action: 'status', port });
          assert.match(result.notes[0], /server process exited/);
          assert.doesNotMatch(result.notes[0], /SyntaxError|npm run|Ready at/);
        }
      } finally {
        await stopPreview(session.id);
        revision = 'b'.repeat(40);
      }
    }
  );

async function decline(result: Promise<unknown>, kind: string) {
  for (let n = 0; n < 100 && !permitAsks().length; n++) await new Promise((r) => setTimeout(r, 10));
  const card = permitAsks()[0];
  assert.equal(card?.local?.preview, kind);
  assert.ok(answerPermit(card.id, card.code, false));
  await result;
}

test('a Plan reviewer can request, inspect and stop its own preview without command access', async () => {
  const { turn: base, chat, mem } = await setup('claude', '');
  const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
  const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
  const { workers } = await import('../src/lib/server/workflows/active.ts');
  const { workerPreviewSession } = await import('../src/lib/server/live/preview-session.ts');
  const { previewRows, workerPreviewPort } = await import('../src/lib/server/live/dev-server.ts');
  const { usePreviewInspectRunner } = await import('../src/lib/server/live/preview-inspect.ts');
  const access = {
    agent: base.agent,
    sources: {},
    folders: [],
    liveReads: true,
    liveWrites: true,
    aiReadsText: true
  };
  await mem.setSetting(chatChoiceKey(chat), { profile: idOf(base.agent), mode: 'plan' });
  session.commandsFine = false;
  delete session.preset;
  const turn = openTurn({
    agent: base.agent,
    chat,
    access,
    mode: 'plan',
    firstLine: 1,
    now: new Date()
  })!;
  const controller = new AbortController();
  const worker = {
    turnSession: session.id,
    controller,
    task: { stage_id: 'audit' },
    run: { current_stage_index: 0, stages: [{ id: 'audit' }] }
  } as unknown as import('../src/lib/server/workflows/active.ts').Worker;
  workers.set(chat, worker);
  turn.workflowPreview = { ...base.write!, session: workerPreviewSession(session) };
  async function rpc(action?: string) {
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: action ? 'tools/call' : 'tools/list',
          params: action
            ? {
                name: 'dev_server',
                arguments:
                  action === 'lease'
                    ? { action }
                    : { action, port: 4321, ...(action === 'start' && { command }) }
              }
            : {}
        })
      })
    );
    return (await response.json()).result;
  }
  try {
    const tools = (await rpc()).tools.map((tool: { name: string }) => tool.name);
    assert.ok(tools.includes('dev_server'));
    const reserved = await rpc('lease');
    assert.match(JSON.stringify(reserved), /Reserved 127/);
    assert.equal(permitAsks().length, 0);
    assert.ok(!tools.includes('run_command') && !tools.includes('write_file'));
    const start = rpc('start');
    for (let i = 0; i < 150 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    assert.equal(card?.local?.preview, 'dev-server');
    assert.equal(running, false);
    assert.ok(answerPermit(card.id, card.code, true));
    const launched = await start;
    assert.equal(running, true, JSON.stringify(launched));
    assert.equal(session.commandsFine, false);
    assert.equal(turn.write, undefined);
    const row = previewRows().find((r) => r.chat === chat)!;
    assert.ok(row.ready && workerPreviewPort(session.id, row.port, row.token));
    assert.ok(!workerPreviewPort('different', row.port, row.token));
    usePreviewInspectRunner(async (req) => {
      writeFileSync(
        req.output,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
          'base64'
        )
      );
      return '{"path":"/","title":"Garden"}';
    });
    const inspected = await rpc('inspect');
    assert.equal(inspected.content[1]?.type, 'image', JSON.stringify(inspected));
    worker.turnSession = 'another';
    await rpc('stop');
    assert.equal(running, true);
    worker.turnSession = session.id;
    await rpc('stop');
    assert.equal(running, false);
    assert.ok(!workerPreviewPort(session.id, row.port, row.token));
    assert.match(JSON.stringify(await rpc('start')), /already used/);
    assert.equal(permitAsks().length, 0);
    // A new worker attempt can request its own review, never inherit a decision.
    workers.set(chat, { ...worker });
    await decline(rpc('start'), 'dev-server');
    assert.equal(running, false);
    assert.match(JSON.stringify(await rpc('start')), /declined/);
  } finally {
    usePreviewInspectRunner();
    workers.delete(chat);
    controller.abort();
    closeTurn(turn);
    await stopPreview(session.id);
  }
});

test('team preview resolves a saved launch on the worker path and requests setup only for a fresh checkout', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Mac dependency setup');
  const { turn, chat, mem } = await setup('codex', '');
  const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, projectKey } = await import('../src/lib/server/folder-defaults.ts');
  const { workers } = await import('../src/lib/server/workflows/active.ts');
  const { activateWorkerPermissions, envelopePermissions } =
    await import('../src/lib/server/live/worker-grants.ts');
  const { workerPreviewSession } = await import('../src/lib/server/live/preview-session.ts');
  const { developmentFor, projectOptions } = await import('../src/lib/server/live/development.ts');
  const source = join(realpathSync(root), 'home', 'Greenhouse');
  mkdirSync(join(source, '.git'), { recursive: true });
  const folder = (await createFolder('Greenhouse'))!.id;
  await saveDefaults(folder, {
    project: '~/Greenhouse',
    isolated: true,
    development: {
      command,
      port: 4321,
      install: 'npm install',
      browser: 'Default',
      credentials: [],
      files: []
    }
  });
  await moveChats([chat], folder);
  await mem.setSetting(projectKey(chat), source);
  session.worktree!.source = source;
  session.folder = session.worktree!.folder = mkdtempSync(join(realpathSync(tmpdir()), 'pv-'));
  const controller = new AbortController();
  workers.set(chat, {
    turnSession: session.id,
    controller
  } as import('../src/lib/server/workflows/active.ts').Worker);
  const grant = envelopePermissions('parent', [folder], {
    version: 1,
    project: { path: source, baseBranch: 'main' },
    posture: 'auto_worktree',
    allowLocalPreviews: true,
    maxConcurrency: 2,
    approvedProviders: [{ cli: 'codex', profileId: 'primary' }]
  });
  const release = activateWorkerPermissions(session, grant, controller.signal, 'auto');
  turn.write!.session = workerPreviewSession(session);
  try {
    assert.ok(release);
    writeFileSync(
      join(session.folder, 'package.json'),
      JSON.stringify({ scripts: { dev: 'app' } })
    );
    const scripts = (s?: Session) => projectOptions(folder, '~/Greenhouse', true, false, s);
    assert.deepEqual((await scripts(session))?.scripts, ['npm run dev']);
    assert.deepEqual((await scripts())?.scripts, []);
    assert.deepEqual(
      (await scripts({ ...session, worktree: { ...session.worktree!, source: root } }))?.scripts,
      []
    );
    const configuration = (await developmentFor(session))!.launch.name;
    const start = () => manageServer(turn, { action: 'start', configuration });
    assert.match((await start()).notes.join(' '), /run_command for npm install/);
    assert.equal(permitAsks().length, 0);
    mkdirSync(join(session.folder, 'node_modules'));
    // The reviewed offline launch can now run in the worker checkout.
    const launched = await start();
    assert.equal(launched.actionOutcome, 'changed', JSON.stringify(launched));
    assert.equal(permitAsks().length, 0);
  } finally {
    controller.abort();
    release?.();
    workers.delete(chat);
    await stopPreview(session.id);
    rmSync(session.folder, { recursive: true, force: true });
  }
});

test('a reviewed Auto step leases one preview, reuses it across edits and cannot cycle ports after stop', async () => {
  const { turn, chat, decisions } = await setup('claude', '');
  const { workers } = await import('../src/lib/server/workflows/active.ts');
  const { activateWorkerPermissions, reviewWorkerPermissions } =
    await import('../src/lib/server/live/worker-grants.ts');
  const { workerPreviewSession } = await import('../src/lib/server/live/preview-session.ts');
  const { previewRows } = await import('../src/lib/server/live/dev-server.ts');
  const { portReserved } = await import('../src/lib/server/live/preview-ports.ts');
  const controller = new AbortController();
  const worker = {
    turnSession: session.id,
    controller
  } as import('../src/lib/server/workflows/active.ts').Worker;
  workers.set(chat, worker);
  const grant = reviewWorkerPermissions('parent', [], {
    selected: [0],
    commands: true,
    autoCommands: true,
    autoPreviews: true,
    developer: true,
    worktrees: false,
    autoSave: false
  })!;
  const release = activateWorkerPermissions(session, grant, controller.signal, true)!;
  turn.write!.session = workerPreviewSession(session);
  multiple = true;
  calls.length = 0;
  try {
    const lease = await manageServer(turn, { action: 'lease' });
    const port = Number(lease.notes[0].match(/127[.]0[.]0[.]1:(\d+)/)?.[1]);
    assert.ok(portReserved(port));
    const cmd = 'npm run dev';
    assert.match(
      (await manageServer(turn, { action: 'start', command: cmd, port: 4321 })).notes[0],
      /lease/
    );
    assert.equal(permitAsks().length, 0);
    const start = { action: 'start' as const, command: cmd, port };
    const results = await Promise.all([manageServer(turn, start), manageServer(turn, start)]);
    assert.equal(
      results.filter((r) => r.actionOutcome === 'changed').length,
      1,
      JSON.stringify(results)
    );
    assert.ok(!portReserved(port));
    assert.equal(permitAsks().length, 0);
    assert.ok(previewRows().some((r) => r.ready && r.port === port));
    assert.match(
      (
        await manageServer(turn, {
          action: 'start',
          command: 'npm run dev -- --port 4186',
          port: 4186
        })
      ).notes[0],
      /Reuse/
    );
    assert.match((await manageServer(turn, { action: 'lease' })).notes[0], /Reuse/);
    assert.equal(calls.length, 1);
    assert.equal(decisions.length, 1);
    assert.match(decisions[0], /temporary/);
    unauthorized = true;
    try {
      const changed = await manageServer(turn, { action: 'status' });
      assert.match(changed.notes[0], /HTTP 401/);
      assert.ok(!previewRows().some((row) => row.port === port && row.ready));
    } finally {
      unauthorized = false;
    }
    // A retry in the very same chat and session cannot tear down its predecessor.
    workers.set(chat, { ...worker });
    assert.match((await manageServer(turn, { action: 'stop', port })).notes[0], /this step/);
    assert.equal(running, true);
    workers.set(chat, worker);
    await manageServer(turn, { action: 'stop', port });
    assert.doesNotMatch(
      (await manageServer(turn, { action: 'status' })).notes[0],
      /Last preview|ready/
    );
    for (const p of [port, 4191, 4192, 4193]) {
      assert.match(
        (await manageServer(turn, { action: 'start', port: p, command: cmd })).notes[0],
        /already used/
      );
    }
    assert.equal(permitAsks().length, 0);
    assert.equal(calls.length, 1);
    workers.set(chat, { ...worker });
    failStart = true;
    const automatic = { command: cmd, action: 'start' as const };
    const failed = await manageServer(turn, automatic);
    assert.match(failed.notes[0], /dependency is missing/);
    assert.match(failed.notes[0], /One Auto correction/);
    const status = async () => (await manageServer(turn, { action: 'status' })).notes.join(' ');
    assert.match(await status(), /server process exited/);
    assert.doesNotMatch(await status(), /dependency is missing|SyntaxError/);
    const unsupported = await manageServer(turn, { ...automatic, command: 'npm run something' });
    assert.match(unsupported.notes[0], /outside the approved preview.*One Auto correction/);
    failStart = false;
    assert.equal((await manageServer(turn, automatic)).actionOutcome, 'changed');
    assert.equal(permitAsks().length, 0);
    assert.equal(running, true);
    assert.doesNotMatch(await status(), /Last preview/);
    const { revokeWorkerPermissions } = await import('../src/lib/server/live/worker-grants.ts');
    revokeWorkerPermissions([chat]);
    assert.match(await status(), /Preview access ended/);
    assert.equal(running, false);
    assert.ok(!previewRows().some((r) => r.session === session.id));
  } finally {
    failStart = false;
    release();
    controller.abort();
    workers.delete(chat);
    await stopPreview(session.id);
    multiple = false;
  }
});

test('parent delivery reports an authentication failure without saving a live preview', async () => {
  const { turn, chat } = await setup('codex', '');
  const { resultSession } = await import('../src/lib/server/live/preview-session.ts');
  const { previewRows } = await import('../src/lib/server/live/dev-server.ts');
  const lease = resultSession(chat, session.worktree!, async () => true);
  turn.write!.session = lease;
  turn.mode = 'approve';
  multiple = unauthorized = true;
  try {
    const pending = manageServer(turn, {
      action: 'start',
      command: 'npm run dev',
      deliverPath: '/studio'
    });
    for (let n = 0; n < 120 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    assert.ok(card);
    const port = Number(new URL(card.fields.find((f) => f.name === 'Address')!.value).port);
    assert.ok(answerPermit(card.id, card.code, true));
    const result = await pending;
    assert.notEqual(result.actionOutcome, 'changed');
    assert.match(result.notes.join(' '), /HTTP 401.*authentication/);
    assert.ok(!previewRows().some((row) => row.session === lease.id));
    for (const selected of [port, undefined]) {
      const status = await manageServer(turn, { action: 'status', port: selected });
      assert.match(status.notes[0], /HTTP 401/);
      assert.doesNotMatch(status.notes[0], /studio|npm run|SyntaxError/);
    }
  } finally {
    multiple = unauthorized = false;
    await stopPreview(lease.id);
  }
});

test('parent result previews require local review and recheck the checkout after approval', async () => {
  const { turn, chat } = await setup('codex', '');
  const { resultSession } = await import('../src/lib/server/live/preview-session.ts');
  let valid = true;
  const lease = resultSession(chat, session.worktree!, async () => valid);
  turn.write!.session = lease;
  turn.mode = 'approve';
  const input = { action: 'start' as const, command: 'npm run dev' };
  await decline(manageServer(turn, input), 'dev-server');
  assert.equal(running, false);
  turn.write!.previewIntent = undefined;
  const pending = manageServer(turn, input);
  for (let n = 0; n < 120 && !permitAsks().length; n++) await new Promise((r) => setTimeout(r, 10));
  const card = permitAsks()[0];
  assert.equal(card?.chat, chat);
  assert.match(JSON.stringify(card.fields), /npm run dev/);
  valid = false;
  assert.ok(answerPermit(card.id, card.code, true));
  assert.notEqual((await pending).actionOutcome, 'changed');
  assert.equal(running, false);
});

test('checkout routing does not grant permission for a compound request', () => {
  const text = 'Check out #644 and proceed.';
  assert.ok(needsManagedCheckout(text));
  assert.ok(needsManagedCheckout(prompt, previewIntent(prompt)));
  assert.equal(memberCheckoutIntent(text), undefined);
  assert.equal(previewIntent(text), undefined);
  assert.equal(needsManagedCheckout('Fix the checkout page in #644'), false);
});

test('an unverified Auto fetch needs review and cannot automatically launch', async () => {
  const { turn } = await setup('codex');
  const result = checkoutPull(turn, 829);
  for (let n = 0; n < 100 && !permitAsks().length; n++) await new Promise((r) => setTimeout(r, 10));
  const card = permitAsks()[0];
  assert.equal(card?.local?.preview, 'checkout-pr');
  assert.ok(JSON.stringify(card.fields).includes('a'.repeat(40)));
  assert.ok(answerPermit(card.id, card.code, true));
  assert.equal((await result).actionOutcome, 'changed');
  assert.equal(turn.write!.previewIntent?.checkedOut, undefined);
  const refused = checkoutPull((await setup('codex')).turn, 829);
  await decline(refused, 'checkout-pr');
  assert.notEqual((await refused).actionOutcome, 'changed');
  const native = (await setup('codex')).turn;
  native.native = {} as NonNullable<LiveTurn['native']>;
  assert.notEqual((await checkoutPull(native, 829)).actionOutcome, 'changed');
  assert.equal(permitAsks().length, 0);
});

test('member checkout is scoped to the exact pull and active login, with no authority to launch', async () => {
  for (const text of [
    'Please pull PR #829 and run tests',
    'Pull PR #829\nThen test it',
    'Fetch PR #829 and npm run build'
  ])
    assert.deepEqual(memberCheckoutIntent(text), { pr: 829, memberOnly: true });
  const text = 'Please pull down PR #829 and review the changes.';
  for (const words of [
    'Do not pull PR 829',
    'pull PR 829 and deploy',
    'pull PR 829 and PR 830',
    'someone said pull PR 829',
    'if ready pull #829',
    'pull #829; run code'
  ])
    assert.equal(memberCheckoutIntent(words), undefined);
  const request = async () => {
    const { turn } = await setup('codex', text);
    turn.write!.previewIntent = memberCheckoutIntent(text);
    return turn;
  };
  calls.length = 0;
  await decline(checkoutPull(await request(), 829), 'checkout-pr');
  membership = '42';
  try {
    await decline(checkoutPull(await request(), 830), 'checkout-pr');
    const mismatch = await request();
    mismatch.write!.previewIntent = memberCheckoutIntent(
      'fetch https://github.com/other/maps/pull/829 for review'
    );
    await decline(checkoutPull(mismatch, 829), 'checkout-pr');
    login = '17';
    assert.notEqual((await checkoutPull(await request(), 829)).actionOutcome, 'changed');
    assert.deepEqual(calls, []);
    login = '42';
    revision = 'a'.repeat(40);
    const active = await request();
    assert.equal((await checkoutPull(active, 829)).actionOutcome, 'changed');
    assert.deepEqual(calls, ['orchard/maps#829']);
    assert.equal(permitAsks().length, 0);
    await decline(
      approvePreview(
        active,
        { kind: 'dev-server', command, port: 4321, restart: false, trusted: true },
        'Start?',
        'Review',
        {}
      ),
      'dev-server'
    );
  } finally {
    revision = 'b'.repeat(40);
    membership = undefined;
    login = '42';
    calls.length = 0;
  }
});

test('a different target, skipped step, replacement server or changed authorization cannot reuse Auto', async () => {
  const { turn, decisions } = await setup('codex');
  const check = (action: Parameters<typeof approvePreview>[1]) =>
    decline(approvePreview(turn, action, 'Preview?', 'Test', {}), action.kind);
  const start = { kind: 'dev-server', command, port: 4321, restart: false } as const;
  const open = {
    kind: 'open-preview',
    browser: 'Microsoft Edge',
    port: 4321,
    token: 'a',
    single: true
  } as const;
  await check(start);
  assert.equal(await approvePreview(turn, start, 'Preview?', 'Test', {}), false);
  assert.equal(permitAsks().length, 0);
  turn.write!.previewIntent = previewIntent(prompt);
  await check({ kind: 'checkout-pr', number: 830, repo: 'orchard/maps' });
  assert.equal(
    await approvePreview(
      turn,
      { kind: 'checkout-pr', number: 829, repo: 'orchard/maps' },
      'Preview?',
      'Test',
      {}
    ),
    false
  );
  turn.write!.previewIntent = previewIntent('Check out https://github.com/Orchard/maps/pull/42');
  await check({ kind: 'checkout-pr', number: 42, repo: 'other/maps' });
  for (const action of [
    { ...start, port: 4322 },
    { ...start, restart: true },
    { ...open, browser: 'Safari' },
    { ...open, token: 'b' }
  ]) {
    turn.write!.previewIntent = { ...previewIntent(prompt), checkedOut: 829, startedToken: 'a' };
    await check(action);
  }
  turn.write!.previewIntent = previewIntent('Open the preview in Edge');
  await check({ ...open, single: false });
  assert.deepEqual(decisions, []);
  assert.ok(await previewAllowed(turn, 'checkout-pr'));
  session = { ...session, fetchesFine: null };
  assert.equal(await previewAllowed(turn, 'checkout-pr'), false);
  session = { ...session, preset: undefined };
  assert.equal(await previewAllowed(turn, 'dev-server'), false);
  session = { ...session, commandsFine: false };
  assert.equal(await previewAllowed(turn), false);
});

test('word paths on verified ports reach Auto or review while unsafe fields fail before a card', async () => {
  const { turn, decisions } = await setup('codex', 'Open the preview in Edge');
  const action = {
    kind: 'open-preview',
    port: 4311,
    browser: 'Microsoft Edge',
    token: 'example',
    single: true
  } as const;
  const open = (Address: string) =>
    approvePreview(turn, action, 'Open the preview?', 'Local preview', { Address });
  const url = 'http://127.0.0.1:4311/this-page-does-not-exist';
  for (const unsafe of ['read\u0000me', 'read\u202eme', 'a'.repeat(4001)]) {
    assert.equal(await open(unsafe), null);
    assert.equal(permitAsks().length, 0);
  }
  assert.deepEqual(decisions, []);
  assert.equal(await open(url), 'auto');
  assert.equal(decisions.length, 1);
  turn.write!.previewIntent = undefined;
  await decline(open(url + '?API_KEY=sample&code=123456'), 'open-preview');
});

test('folder settings discover, save and reopen large selections of files and Keychain entries', async () => {
  await setup('codex');
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const { saveBinding } = await import('../src/lib/server/credentials.ts');
  const folder = (await createFolder('Services'))!.id;
  const source = join(realpathSync(root), 'home', 'Services');
  mkdirSync(join(source, '.git'), { recursive: true });
  const files: string[] = [],
    credentials: string[] = [];
  for (let i = 0; i < 64; i++) {
    const app = 'apps/site' + i;
    mkdirSync(join(source, app), { recursive: true });
    const name = app + '/.env';
    writeFileSync(join(source, name), 'SITE_' + i + '=demo');
    files.push(name);
  }
  for (let i = 0; i < 16; i++) {
    const row = await saveBinding(
      'preview',
      {
        scope: 'folder',
        folder,
        label: 'Example ' + i,
        source: 'new',
        token: 'demo-' + 'value' + i
      },
      undefined,
      undefined,
      'SITE_KEY_' + i
    );
    assert.ok(row);
    credentials.push(row.id);
  }
  const development = { command, port: 4321, install: '', browser: 'Default', files, credentials };
  const config = { project: '~/Services', isolated: true, development };
  await saveDefaults(folder, config);
  assert.deepEqual(await folderDefaults(folder), config);
  await assert.rejects(
    saveDefaults(folder, {
      ...config,
      development: { ...development, credentials: [...credentials, credentials[0]] }
    })
  );
});

test('private folder setup needs review in Auto and launches only the approved server', async () => {
  calls.length = 0;
  const { turn, mem, chat, decisions } = await setup(
    'claude',
    'Start the server and open the preview'
  );
  const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults, projectKey } =
    await import('../src/lib/server/folder-defaults.ts');
  const { developmentFor, projectOptions } = await import('../src/lib/server/live/development.ts');
  const { saveBinding, removeCredential } = await import('../src/lib/server/credentials.ts');
  const folder = (await createFolder('Garden'))!.id;
  const source = join(realpathSync(root), 'home', 'Garden');
  mkdirSync(join(source, '.git'), { recursive: true });
  writeFileSync(join(source, '.dev.vars'), 'STORE_NAME=Orchard');
  const project = '~/Garden';
  const token = 'demo' + '-fruit-entry';
  const row = await saveBinding(
    'preview',
    { scope: 'folder', folder, label: 'Inventory', source: 'new', token },
    undefined,
    undefined,
    'STORE_API_KEY'
  );
  assert.ok(row);
  const options = await projectOptions(folder, project);
  assert.deepEqual(options?.files, ['.dev.vars']);
  assert.ok(!JSON.stringify(options).includes(token));
  mock.module('../src/lib/server/live/writes.ts', {
    exports: {
      ...(await import('../src/lib/server/live/writes.ts')),
      runCommand: async (_turn: LiveTurn, cmd: string) => {
        calls.push(cmd);
        return { commandSucceeded: true };
      }
    }
  });
  const development = {
    command,
    port: 4321,
    install: 'npm ci',
    browser: 'Microsoft Edge',
    files: ['.dev.vars'],
    credentials: [row.id]
  };
  const config = { project, isolated: true, development };
  await assert.rejects(saveDefaults(folder, { ...config, isolated: false }));
  await assert.rejects(saveDefaults(folder, { ...config, connectors: false }));
  await saveDefaults(folder, config);
  assert.deepEqual(await folderDefaults(folder), config);
  await moveChats([chat], folder);
  await mem.setSetting(projectKey(chat), project);
  session.worktree!.source = source;
  // The managed worktree is simulated. macOS temporary paths include a random, key-like component.
  session.folder = session.worktree!.folder = mkdtempSync(join(realpathSync(tmpdir()), 'pv-'));
  session.worktree!.initial = 'b'.repeat(40);
  turn.write!.credentialSignal = turn.signal;
  const saved = await developmentFor(session);
  assert.ok(saved);
  // Workers select the absolute path even when the folder saves ~/Garden.
  await mem.setSetting(projectKey(chat), source);
  assert.equal((await developmentFor(session, saved.launch.name))?.stamp, saved.stamp);
  assert.equal(await developmentFor(session, 'different app'), undefined);
  assert.equal(await developmentFor({ ...session, worktree: undefined }), undefined);
  assert.equal(
    await developmentFor({ ...session, worktree: { ...session.worktree!, source: root } }),
    undefined
  );
  assert.match(
    (await manageServer(turn, { action: 'status' })).notes.join(' '),
    /configured on port 4321/
  );
  await mem.setSetting(projectKey(chat), project);
  await decline(manageServer(turn, { action: 'start' }), 'dev-server');
  assert.deepEqual(calls, []);
  turn.write!.previewIntent = previewIntent('Start the server and open the preview');
  try {
    const pending = manageServer(turn, { action: 'start' });
    for (let i = 0; i < 120 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    assert.ok(card);
    assert.ok(!JSON.stringify(card).includes(token));
    assert.match(JSON.stringify(card.fields), /STORE_API_KEY/);
    assert.ok(answerPermit(card.id, card.code, true));
    const result = await pending;
    assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
    assert.deepEqual(decisions, ['You approved “Default” (private variables) once.']);
    assert.equal(seen?.STORE_API_KEY, token);
    assert.equal(seen?.STORE_NAME, undefined);
    assert.equal(existsSync(join(session.folder, '.dev.vars')), true);
    assert.ok(!JSON.stringify(result).includes(token));
    assert.equal((await requestBrowser(turn, undefined, 'Default')).actionOutcome, 'changed');
    const { previewRequests, previewRows, requestPreviewView } =
      await import('../src/lib/server/live/dev-server.ts');
    const requested = () =>
      previewRequests().find((r) => r.chat === chat && r.action === 'open')?.id;
    const firstRequest = requested();
    assert.ok(firstRequest);
    const repeated = await manageServer(turn, { action: 'start' });
    assert.equal(repeated.actionOutcome, 'read');
    assert.match(repeated.notes.join(' '), /already running.*4321/);
    turn.write!.previewIntent = previewIntent('Open it in Preview');
    assert.equal((await requestBrowser(turn, 4321, 'Microsoft Edge')).actionOutcome, 'changed');
    assert.ok(requested() && requested() !== firstRequest);
    const launch = previewRows().find((r) => r.chat === chat)!;
    assert.equal(requestPreviewView('close', chat, session.id, 4321, 'stale'), false);
    assert.equal(requestPreviewView('close', 'other', session.id, 4321, launch.token), false);
    assert.equal(requestPreviewView('close', chat, 'other', 4321, launch.token), false);
    turn.write!.previewIntent = previewIntent('Close the preview on port 4321');
    assert.notEqual((await requestPreviewClose(turn, 4343)).actionOutcome, 'changed');
    assert.ok(requested());
    assert.equal((await requestPreviewClose(turn)).actionOutcome, 'changed');
    assert.equal(requested(), undefined);
    assert.equal(previewRequests().find((r) => r.chat === chat)?.action, 'close');
    assert.equal(previewRows().find((r) => r.chat === chat)?.token, launch.token);
    await decline(requestPreviewClose(turn, 4321), 'close-preview');
    turn.write!.previewIntent = previewIntent('Open in Preview');
    assert.equal((await requestBrowser(turn)).actionOutcome, 'changed');
    assert.ok(requested());
    assert.deepEqual(calls, ['npm ci', 'server']);
    await stopPreview(session.id, 4321);
    assert.equal(requested(), undefined);
    assert.equal(existsSync(join(session.folder, '.dev.vars')), false);
    for (const choice of ['session', 'always'] as const) {
      if (choice === 'always') await stopPreview(session.id);
      turn.write!.previewIntent = previewIntent('Start the server');
      const launch = manageServer(turn, { action: 'start' });
      for (let i = 0; i < 150 && !permitAsks().length; i++)
        await new Promise((r) => setTimeout(r, 10));
      const ask = permitAsks()[0];
      assert.ok(ask?.local?.privatePreview);
      assert.ok(answerPermit(ask.id, ask.code, true, undefined, undefined, choice));
      const result = await launch;
      assert.equal(
        decisions.at(-1),
        choice === 'always'
          ? 'You chose Always allow for “Default” (private variables) in this folder.'
          : 'You approved “Default” (private variables) for this work session.'
      );
      assert.doesNotMatch(decisions.join(' '), /STORE_API_KEY|fruit-entry|dev\.vars|npm ci/);
      assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
      await stopPreview(session.id, 4321);
      if (choice === 'always') {
        assert.equal((await developmentFor(session))?.launch.access, 'always');
        await stopPreview(session.id);
        revision = 'b'.repeat(40);
      }
      turn.write!.previewIntent = previewIntent('Start the server');
      const next = await manageServer(turn, { action: 'start' });
      assert.equal(next.actionOutcome, 'changed', next.notes.join(' '));
      assert.equal(permitAsks().length, 0);
      if (choice === 'session') await stopPreview(session.id, 4321);
    }
    // A failed Auto start can retry once in the same turn, then needs review.
    turn.write!.previewIntent = previewIntent('Start the server');
    await stopPreview(session.id, 4321);
    failStart = true;
    try {
      for (let i = 0; i < 2; i++) {
        const attempt = await manageServer(turn, { action: 'start' });
        assert.match(attempt.notes.join(' '), /required dependency is missing/);
        const activity = previewActivity().filter((a) => a.session === session.id);
        assert.equal(activity.length, 1);
        const key = activity[0].token;
        assert.ok(activity[0].exit);
        assert.doesNotMatch(JSON.stringify(activity), /SyntaxError/);
        assert.equal(previewOutput('other', session.id, key), undefined);
        assert.equal(previewOutput(chat, 'other', key), undefined);
        const tail = previewOutput(chat, session.id, key, 'tail');
        assert.match(tail?.text ?? '', /SyntaxError.*\[private\]/);
        const view = previewOutput(chat, session.id, key);
        assert.ok(view && 'revision' in view && view.revision);
        assert.ok(previewOutput(chat, session.id, key, undefined, view.revision)?.unchanged);
        assert.match((await restartFromLogs(turn, 'stale')).notes.join(' '), /changed/);
        assert.match(attempt.lines[0].passage!.passage, /SyntaxError/);
        assert.equal(attempt.lines[0].passage!.mine, false);
        const recent = await manageServer(turn, { action: 'logs' });
        assert.match(recent.lines[0].passage!.passage, /line 42/);
        assert.match(recent.lines[0].passage!.passage, /\[private\]/);
        assert.ok(!JSON.stringify(recent).includes(token));
        assert.equal(permitAsks().length, 0);
      }
      await decline(manageServer(turn, { action: 'start' }), 'dev-server');
      assert.match((await manageServer(turn, { action: 'start' })).notes.join(' '), /declined/);
      assert.equal(permitAsks().length, 0);
    } finally {
      failStart = false;
    }
    const logs = await mem.db.query<{ scope: string }>(
      "select scope from approval_history where chat_id=$1 and category='dev-server' and decision='allowed'",
      [chat]
    );
    for (const scope of ['once', 'session', 'always'])
      assert.ok(logs.rows.some((r) => r.scope === scope));
    await stopPreview(session.id, 4321);
    revision = 'f'.repeat(40);
    turn.write!.previewIntent = previewIntent('Start the server');
    const unknown = manageServer(turn, { action: 'start' });
    for (let i = 0; i < 120 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const review = permitAsks()[0];
    assert.equal(review?.local?.preview, 'dev-server');
    assert.equal(review.local?.privatePreview, undefined);
    assert.equal(answerPermit(review.id, review.code, true, undefined, undefined, 'always'), false);
    assert.ok(answerPermit(review.id, review.code, false));
    await unknown;
    revision = 'b'.repeat(40);
    writeFileSync(join(session.folder, '.dev.vars'), 'APP_NAME=Existing');
    turn.write!.previewIntent = previewIntent('Start the server');
    const conflict = await manageServer(turn, { action: 'start' });
    assert.match(conflict.notes[0], /already contains .dev.vars/);
    assert.doesNotMatch(JSON.stringify(conflict), /Existing|Orchard/);
    rmSync(join(session.folder, '.dev.vars'));
    turn.write!.previewIntent = previewIntent('Start the server');
    assert.equal((await manageServer(turn, { action: 'start' })).actionOutcome, 'changed');
    await removeCredential(row.id);
    for (let i = 0; i < 35 && running; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(running, false);
    await moveChats([chat], null);
    assert.equal(await developmentFor(session), undefined);
  } finally {
    await stopPreview(session.id);
    rmSync(session.folder, { recursive: true, force: true });
  }
});

test('named multi-service launches isolate variables, respect browser targets and stop together', async () => {
  multiple = true;
  const { turn, mem, chat, decisions } = await setup(
    'codex',
    'Start configuration Full stack and open the preview'
  );
  const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, projectKey } = await import('../src/lib/server/folder-defaults.ts');
  const folder = (await createFolder('Group'))!.id;
  const source = join(realpathSync(root), 'home', 'Group');
  mkdirSync(join(source, '.git'), { recursive: true });
  for (const name of ['app', 'api']) {
    mkdirSync(join(source, name));
    writeFileSync(join(source, name, '.env.example'), 'STORE_NAME=' + name);
  }
  const first = {
    name: 'Site',
    port: 4321,
    command: 'npm run dev -w site',
    files: ['app/.env.example'],
    credentials: []
  };
  const second = {
    ...first,
    name: 'API',
    port: 4343,
    command: 'npm run dev -w api',
    files: ['api/.env.example']
  };
  const launch = { name: 'Site alone', browser: 'Microsoft Edge', install: '', services: [first] };
  const full = { ...launch, name: 'Full stack', services: [second, first], target: 4321 };
  const config = { project: '~/Group', isolated: true, development: { launches: [launch, full] } };
  await saveDefaults(folder, config);
  await moveChats([chat], folder);
  await mem.setSetting(projectKey(chat), config.project);
  session.worktree!.source = source;
  turn.write!.previewIntent = previewIntent('Start configuration Full stack and open the preview', [
    'Site alone',
    'Full stack'
  ]);
  assert.equal(turn.write!.previewIntent?.configuration, 'Full stack');
  try {
    calls.length = 0;
    const unknown = await manageServer(turn, { action: 'start', configuration: 'unknown' });
    assert.match(unknown.notes[0], /Unknown/);
    const result = await manageServer(turn, { action: 'start', configuration: 'Full stack' });
    assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
    assert.equal(activePorts.get(4321)?.STORE_NAME, 'app');
    assert.equal(activePorts.get(4343)?.STORE_NAME, 'api');
    assert.equal((await requestBrowser(turn)).actionOutcome, 'changed');
    const { previewRequests } = await import('../src/lib/server/live/dev-server.ts');
    assert.deepEqual(
      previewRequests()
        .filter((r) => r.chat === chat && r.action === 'open')
        .map((r) => r.port),
      [4321]
    );
    assert.ok(!calls.some((c) => c.includes('edgemac')));
    const collision = await manageServer(turn, { action: 'start', configuration: 'Site alone' });
    assert.match(collision.notes[0], /already in use/);
    assert.equal(activePorts.size, 2);
    turn.write!.previewIntent = previewIntent('Close the preview on port 4321');
    assert.equal(
      (await requestPreviewClose(turn, undefined, 'Full stack')).actionOutcome,
      'changed'
    );
    assert.equal(activePorts.size, 2);
    await manageServer(turn, { action: 'stop', port: 4321 });
    assert.equal(activePorts.size, 1);
    assert.deepEqual(
      previewRequests()
        .filter((r) => r.chat === chat && r.action === 'close')
        .map((r) => r.port),
      [4321]
    );
    assert.match((await requestBrowser(turn)).notes[0], /Choose a running preview/);
    await manageServer(turn, { action: 'stop', configuration: 'Full stack' });
    assert.equal(activePorts.size, 0);

    // Internet alone needs review. Only the requested service and its children get it.
    const online = { ...full, services: [{ ...second, internet: true }, first] };
    await saveDefaults(folder, { ...config, development: { launches: [online] } });
    session.worktree!.initial = revision;
    const start = () => {
      turn.write!.previewIntent = previewIntent('Start configuration Full stack', [full.name]);
      return manageServer(turn, { action: 'start', configuration: full.name });
    };
    await decline(start(), 'dev-server');
    assert.equal(activePorts.size, 0);
    const pending = start();
    for (let i = 0; i < 120 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    assert.equal(card.local?.internet, true);
    assert.match(card.local!.title, /internet access/);
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'always'));
    assert.equal((await pending).actionOutcome, 'changed');
    assert.equal(
      decisions.at(-1),
      'You chose Always allow for “Full stack” (internet access) in this folder.'
    );
    assert.deepEqual([...onlinePorts], [4343]);
    await manageServer(turn, { action: 'stop', configuration: full.name });
    assert.equal((await start()).actionOutcome, 'changed');
    assert.equal(permitAsks().length, 0);
    assert.deepEqual([...onlinePorts], [4343]);
    const records = await mem.db.query(
      "select scope from approval_history where chat_id=$1 and category='dev-server-internet' and decision='allowed'",
      [chat]
    );
    assert.equal(records.rows.length, 2);
    assert.ok(records.rows.every((r) => r.scope === 'always'));
    // Revoking access in settings stops the existing processes too.
    await saveDefaults(folder, config);
    for (let i = 0; i < 70 && activePorts.size; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(onlinePorts.size, 0);
    assert.equal(activePorts.size, 0);
    assert.deepEqual(nativeCalls, []);
    const native = { ...full, trusted: true };
    await saveDefaults(folder, { ...config, development: { launches: [native] } });
    const reviewing = start();
    for (let i = 0; i < 120 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const ask = permitAsks()[0];
    assert.equal(ask.local?.trusted, true);
    assert.match(ask.local!.detail!, /outside the sandbox/);
    assert.ok(answerPermit(ask.id, ask.code, true, undefined, undefined, 'always'));
    assert.equal((await reviewing).actionOutcome, 'changed');
    assert.equal(
      decisions.at(-1),
      'You chose Always allow for “Full stack” (outside the sandbox) in this folder.'
    );
    assert.deepEqual(
      nativeCalls,
      native.services.map((s) => s.command)
    );
    await manageServer(turn, { action: 'stop', configuration: full.name });
    session.preset!.native = { root: session.folder, developer: 'fixture', connections: [] };
    assert.equal((await start()).actionOutcome, 'changed');
    const before = revision;
    revision = 'd'.repeat(40);
    const { sessionChanged } = await import('../src/lib/server/live/session-events.ts');
    sessionChanged();
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(activePorts.has(4321));
    revision = before;
    delete session.preset!.native;
    assert.equal(permitAsks().length, 0);
    await manageServer(turn, { action: 'stop', configuration: full.name });
    const audit = await mem.db.query(
      "select scope from approval_history where chat_id=$1 and category='dev-server-trusted' and decision='allowed'",
      [chat]
    );
    assert.equal(audit.rows.length, 2);
    clean = false;
    await decline(start(), 'dev-server');
    clean = true;
    revision = 'e'.repeat(40);
    await decline(start(), 'dev-server');
    assert.equal(nativeCalls.length, 4);
  } finally {
    await stopPreview(session.id);
    multiple = false;
  }
});

const configure =
  'Pull PR 829, configure and start just the marketing website, and open it in Edge.';
test('an app request retains its scope and exclusions', () => {
  assert.deepEqual(previewIntent(configure), {
    pr: 829,
    server: 'start',
    app: 'marketing',
    configure: true,
    browser: 'Microsoft Edge'
  });
  assert.equal(previewIntent('Start only the billing app')?.app, 'billing');
  for (const ask of [
    'Do not start the billing app',
    'Start the billing app and the admin app',
    'Only pull PR 829 and start the server',
    'Run the billing app unless busy'
  ])
    assert.equal(previewIntent(ask), undefined);
});
for (const cli of ['claude', 'codex'] as const)
  test(
    cli +
      ' combines workspace setup and start, checks the revision and opens only the requested app',
    async () => {
      multiple = false;
      calls.length = 0;
      const { turn, mem, chat, decisions } = await setup(cli, configure);
      const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
      const { saveDefaults, folderDefaults, projectKey } =
        await import('../src/lib/server/folder-defaults.ts');
      const { folderSettings } = await import('../src/lib/server/live/folder-settings.ts');
      const line = crypto.randomUUID();
      await mem.db.query(
        "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you',$3)",
        [line, chat, configure]
      );
      Object.assign(turn, { list: { line } });
      const name = cli === 'claude' ? 'South' : 'North';
      const folder = (await createFolder(name))!.id;
      const source = join(realpathSync(root), 'home', name);
      mkdirSync(join(source, '.git'), { recursive: true });
      mkdirSync(join(source, 'apps/marketing'), { recursive: true });
      writeFileSync(join(source, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
      writeFileSync(
        join(source, 'apps/marketing/package.json'),
        JSON.stringify({ scripts: { dev: 'hidden' } })
      );
      const config = { project: '~/' + name, isolated: true };
      await saveDefaults(folder, config);
      await moveChats([chat], folder);
      await mem.setSetting(projectKey(chat), config.project);
      session.worktree!.source = source;
      session.folder = session.worktree!.folder = mkdtempSync(join(realpathSync(tmpdir()), 'pv-'));
      const service = {
        command,
        port: 4321,
        name: 'Marketing',
        internet: true,
        files: [],
        credentials: []
      };
      const launch = {
        name: 'Marketing',
        install: '' as const,
        browser: 'Microsoft Edge' as const,
        services: [service]
      };
      try {
        revision = 'a'.repeat(40);
        const checkout = await checkoutPull(turn, 829);
        assert.equal(checkout.actionOutcome, 'changed', checkout.notes.join(' '));
        const stage = await folderSettings(
          turn,
          { action: 'propose', configurations: [launch] },
          turn.signal
        );
        assert.match(stage.notes.join(' '), /prepared/);
        assert.equal(permitAsks().length, 0);
        const start = manageServer(turn, { action: 'start', configuration: 'Marketing' });
        for (let i = 0; i < 150 && !permitAsks().length; i++)
          await new Promise((r) => setTimeout(r, 10));
        const card = permitAsks()[0];
        if (!card) assert.fail((await start).notes.join(' '));
        assert.ok(card?.local?.setupPreview);
        assert.match(JSON.stringify(card.fields), /PR #829/);
        cold = true;
        assert.ok(
          answerPermit(
            card.id,
            card.code,
            true,
            undefined,
            undefined,
            cli === 'claude' ? 'save' : undefined
          )
        );
        const result = await start;
        assert.match(
          decisions.at(-1)!,
          cli === 'claude'
            ? /approved saving “Marketing” in this folder and starting it once/
            : /approved “Marketing”.* once/
        );
        assert.match(result.notes.join(' '), /Server ready/);
        assert.equal(
          (await requestBrowser(turn, 4321, 'Safari')).actionOutcome === 'changed',
          false
        );
        assert.equal((await requestBrowser(turn)).actionOutcome, 'changed');
        assert.equal(!!(await folderDefaults(folder)).development, cli === 'claude');
        await stopPreview(session.id);
        const full = {
          ...launch,
          name: 'Stack',
          services: [service, { ...service, name: 'Second', port: 4567, command: 'npm run dev' }]
        };
        await saveDefaults(folder, {
          ...config,
          development: { launches: [full, { ...launch, access: 'always' }] }
        });
        turn.write!.previewIntent = {
          ...previewIntent(configure),
          checkedOut: 829,
          checkoutHead: revision
        };
        assert.match(
          (await manageServer(turn, { action: 'start', configuration: 'Stack' })).notes.join(' '),
          /Only the requested/
        );
        assert.equal((await manageServer(turn, { action: 'start' })).actionOutcome, 'changed');
        assert.equal(permitAsks().length, 0);
        await stopPreview(session.id);
        revision = 'b'.repeat(40);
        assert.match((await manageServer(turn, { action: 'start' })).notes.join(' '), /revision/);
      } finally {
        revision = 'b'.repeat(40);
        await stopPreview(session.id);
        rmSync(session.folder, { recursive: true, force: true });
      }
    }
  );

test('a UI edit can save a narrow launch, start in the same turn and reuse it from another chat', async () => {
  const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults, projectKey } =
    await import('../src/lib/server/folder-defaults.ts');
  const { folderSettings } = await import('../src/lib/server/live/folder-settings.ts');
  const { previewRows } = await import('../src/lib/server/live/dev-server.ts');
  const folder = (await createFolder('Gallery'))!.id;
  const source = join(realpathSync(root), 'home', 'Gallery');
  mkdirSync(join(source, '.git'), { recursive: true });
  writeFileSync(join(source, 'package.json'), JSON.stringify({ scripts: { dev: 'hidden' } }));
  const project = '~/Gallery';
  const question = 'Add keyboard controls to the gallery page.';
  const launch = {
    name: 'Gallery UI',
    install: '' as const,
    browser: 'Default' as const,
    services: [{ name: 'Gallery', command: 'npm run dev', files: [] }]
  };
  const input = { action: 'propose' as const, configurations: [launch] };
  const start = { action: 'start' as const, configuration: launch.name };
  let paused = 0;
  async function edit(cli: 'claude' | 'codex') {
    const { turn, mem, chat } = await setup(cli, question);
    assert.equal(turn.write!.previewIntent, undefined);
    const line = crypto.randomUUID();
    await mem.db.query("insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you',$3)", [
      line,
      chat,
      question
    ]);
    Object.assign(turn, { list: { line } });
    await moveChats([chat], folder);
    await mem.setSetting(projectKey(chat), project);
    session.worktree!.source = source;
    session.folder = session.worktree!.folder = mkdtempSync(join(realpathSync(tmpdir()), 'pv-'));
    turn.pauseIdle = () => {
      paused++;
      return () => {
        paused--;
      };
    };
    return turn;
  }
  async function review(task: ReturnType<typeof folderSettings>, save: boolean, allow: boolean) {
    for (let n = 0; n < 150 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    if (!card) assert.fail((await task).notes.join(' '));
    assert.equal(paused, 1);
    if (save) {
      assert.ok(card.local?.folderSettings);
      assert.match(card.local.title, /Save this preview/);
      assert.match(JSON.stringify(card.fields), /Auto port.*Local only/);
    } else assert.equal(card.local?.preview, 'dev-server');
    assert.ok(answerPermit(card.id, card.code, allow));
    const result = await task;
    assert.equal(paused, 0);
    return result;
  }
  calls.length = 0;
  const first = await edit('claude');
  await saveDefaults(folder, { project, isolated: true });
  try {
    const saved = await review(folderSettings(first, input, first.signal), true, true);
    assert.match(
      saved.notes.join(' '),
      /continue this turn.*dev_server.*"start".*configuration "Gallery UI"/
    );
    assert.ok(!calls.includes('server'));
    const config = (await folderDefaults(folder)).development;
    assert.ok(config && 'launches' in config);
    assert.equal(config.launches[0].access, 'ask');
    assert.equal(config.launches[0].services[0].port, undefined);
    const started = await review(manageServer(first, start), false, true);
    assert.match(started.notes.join(' '), /Server ready at http:\/\/127\.0\.0\.1:4321/);
    assert.ok(previewRows().some((r) => r.session === session.id && r.ready && r.port === 4321));
    const original = session.folder;
    try {
      session.folder = original + '\u202e';
      const blocked = await requestBrowser(first, 4321, 'Microsoft Edge');
      assert.match(blocked.notes.join(' '), /blocked the preview before review/);
      assert.doesNotMatch(blocked.notes.join(' '), /declined|expired/);
      assert.equal(permitAsks().length, 0);
    } finally {
      session.folder = original;
    }
  } finally {
    await stopPreview(session.id);
    rmSync(session.folder, { recursive: true, force: true });
  }
  const second = await edit('codex');
  try {
    const inspect = await folderSettings(
      second,
      { action: 'inspect', changedPaths: ['src/gallery.ts'] },
      second.signal
    );
    assert.match(JSON.stringify(inspect.lines), /Gallery UI/);
    await review(manageServer(second, start), false, false);
    assert.match((await manageServer(second, start)).notes.join(' '), /declined/);
    assert.equal(permitAsks().length, 0);
    assert.equal(calls.filter((c) => c === 'server').length, 1);
  } finally {
    await stopPreview(session.id);
    rmSync(session.folder, { recursive: true, force: true });
  }
  const third = await edit('claude');
  try {
    const add = { ...input, configurations: [{ ...launch, name: 'Other' }] };
    assert.ok((await review(folderSettings(third, add, third.signal), true, false)).refused);
    assert.ok((await folderSettings(third, add, third.signal)).refused);
    assert.match((await manageServer(third, start)).notes.join(' '), /declined/);
    assert.equal(permitAsks().length, 0);
  } finally {
    await stopPreview(session.id);
    rmSync(session.folder, { recursive: true, force: true });
  }
});

test('a settings change explains the stop and an older branch can omit only missing files once', async () => {
  const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults, projectKey } =
    await import('../src/lib/server/folder-defaults.ts');
  const { previewRows, previewNotices, retryPreview } =
    await import('../src/lib/server/live/dev-server.ts');
  const { turn, mem, chat } = await setup('codex', 'Change a heading.');
  // Exercise the same POST as the chat controls with the simulated work session.
  const turns = await import('../src/lib/server/live/turn.ts');
  const mocked = mock.module('../src/lib/server/live/turn.ts', {
    exports: {
      ...turns,
      openTurn(options: Parameters<typeof turns.openTurn>[0]) {
        const local = turns.openTurn(options);
        if (local?.write) local.write.session = session;
        return local;
      }
    }
  });
  async function click(token: string, id = session.id, action = 'previewNotice') {
    const { POST } = await import('../src/routes/api/chats/[id]/work/+server.ts');
    const response = await POST({
      params: { id: chat },
      request: new Request('http://localhost/api/chats/' + chat + '/work', {
        method: 'POST',
        body: JSON.stringify({ session: id, [action]: token })
      })
    } as Parameters<typeof POST>[0]);
    const { ok, message } = await response.json();
    return {
      notes: [message],
      actionOutcome: ok ? ('changed' as const) : undefined,
      lines: [],
      heading: ''
    };
  }
  const folder = (await createFolder('Studio'))!.id;
  const source = join(realpathSync(root), 'home', 'Studio');
  const project = '~/Studio';
  mkdirSync(join(source, '.git'), { recursive: true });
  const files = ['apps/gallery/.env', 'apps/admin/.env'];
  for (const app of ['admin', 'gallery']) {
    mkdirSync(join(source, 'apps', app), { recursive: true });
    writeFileSync(join(source, 'apps', app, '.env'), 'COLOR=green');
  }
  const tree = mkdtempSync(join(realpathSync(tmpdir()), 'pv-'));
  mkdirSync(join(tree, 'apps', 'gallery'), { recursive: true });
  const config = (browser: string, selected: string[], trusted = false) => ({
    project,
    isolated: true,
    development: {
      launches: [
        {
          name: 'Studio',
          browser,
          access: 'ask',
          install: '',
          ...(trusted ? { trusted } : {}),
          services: [
            {
              name: 'Gallery',
              command: 'cd apps/gallery && npm run dev',
              files: selected,
              credentials: []
            }
          ]
        }
      ]
    }
  });
  const start = { action: 'start' as const, configuration: 'Studio' };
  const notice = () => previewNotices().find((n) => n.chat === chat);
  async function review(task: ReturnType<typeof manageServer>, skip = false) {
    for (let i = 0; i < 150 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    if (!card) assert.fail((await task).notes.join(' '));
    assert.equal(card.local?.preview, 'dev-server');
    if (skip) {
      assert.equal(card.local.privatePreview, undefined);
      assert.match(JSON.stringify(card.fields), /Skipped this launch.*admin/);
    }
    assert.ok(answerPermit(card.id, card.code, true));
    const result = await task;
    assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
  }
  async function stopped() {
    for (let i = 0; i < 100 && (running || !notice()); i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(running, false);
    assert.ok(!previewRows().some((r) => r.chat === chat));
    return notice()!;
  }
  session.folder = session.worktree!.folder = tree;
  session.worktree!.source = source;
  session.worktree!.initial = revision;
  const local = join(tree, files[0]);
  const sibling = join(tree, 'apps/admin');
  try {
    await moveChats([chat], folder);
    await mem.setSetting(projectKey(chat), project);
    await saveDefaults(folder, config('Default', files.slice(0, 1)));
    await review(manageServer(turn, start));
    assert.equal(readlinkSync(local), join(source, files[0]));
    await saveDefaults(folder, config('Safari', files.slice(0, 1)));
    const settings = await stopped();
    assert.equal(settings.reason, 'settings_changed');
    assert.equal(existsSync(local), false);
    assert.match(
      (await manageServer(turn, { action: 'status' })).notes.join(' '),
      /Folder Settings changed/
    );
    assert.equal((await click(settings.token, 'another-session')).actionOutcome, undefined);
    await review(click(settings.token));
    assert.equal(notice(), undefined);
    assert.equal(previewRows().find((r) => r.chat === chat)?.browser, 'Safari');
    const initial = previewRows().find((r) => r.chat === chat)!;
    const logKey = initial.launchId ?? initial.token;
    await review(click(logKey, session.id, 'restartPreview'));
    const replacement = previewRows().find((r) => r.chat === chat)!;
    assert.notEqual(replacement.launchId ?? replacement.token, logKey);
    assert.equal(previewOutput(chat, session.id, logKey), undefined);
    assert.equal((await click(logKey, session.id, 'restartPreview')).actionOutcome, undefined);
    await saveDefaults(folder, config('Safari', files, true));
    const next = await stopped();
    assert.match(
      (await retryPreview(turn, next.token)).notes.join(' '),
      /Gallery.*apps\/admin\/.*apps\/admin\/\.env/
    );
    const missing = notice()!;
    assert.equal(missing.reason, 'missing_folder');
    assert.deepEqual(missing.omit, [files[1]]);
    assert.equal((await retryPreview(turn, next.token)).actionOutcome, undefined);
    assert.equal(permitAsks().length, 0);
    await review(click(missing.token), true);
    assert.equal(notice(), undefined);
    assert.equal(existsSync(sibling), false);
    assert.equal(readlinkSync(local), join(source, files[0]));
    assert.deepEqual(
      (await folderDefaults(folder)).development,
      config('Safari', files, true).development
    );
    revision = 'f'.repeat(40);
    assert.equal((await stopped()).reason, 'revision_changed');
    assert.equal(existsSync(local), false);
    assert.match((await manageServer(turn, start)).notes.join(' '), /missing on this branch/);
    symlinkSync(join(source, 'apps/admin'), sibling);
    assert.match(
      (await retryPreview(turn, notice()!.token)).notes.join(' '),
      /linked or is in a nested/
    );
    assert.equal(permitAsks().length, 0);
    assert.equal(existsSync(local), false);
  } finally {
    mocked.restore();
    revision = 'b'.repeat(40);
    await stopPreview(session.id);
    rmSync(tree, { recursive: true, force: true });
  }
  assert.equal(notice(), undefined);
});

test('older preview approvals appear only on matching turns and never duplicate live receipts', async () => {
  const { chat } = await setup('claude');
  const { logApproval, restorePreviewDecisions } =
    await import('../src/lib/server/approval-history.ts');
  await logApproval(chat, 'dev-server-internet', 'allowed', 'once');
  await logApproval(chat, 'dev-server', 'declined', 'once');
  await logApproval(chat, 'dev-server', 'allowed', 'request');
  await logApproval(chat, 'dev-server', 'allowed', 'always');
  const reply = (decisions: string[] = []) => ({
    role: 'uuli' as const,
    created_at: new Date(Date.now() + 1000).toISOString(),
    trail: {
      steps: [{ kind: 'tool' as const, text: 'Managing the local preview', at: 0 }],
      ms: 5000,
      summary: '',
      decisions
    }
  });
  const old = reply(['Auto approved opening the local preview in Safari.']);
  const earlier = reply();
  earlier.created_at = new Date(Date.now() - 10000).toISOString();
  const recent = reply(['You chose Always allow for “Shop” in this folder.']);
  const recovered = [old, earlier, recent];
  await restorePreviewDecisions(chat, recovered);
  await restorePreviewDecisions(chat, recovered);
  assert.equal(old.trail.decisions.length, 3);
  assert.match(old.trail.decisions[0], /^Preview approval · Internet access · Allow once · /);
  assert.match(old.trail.decisions[1], /^Preview approval · Always allow · /);
  assert.equal(old.trail.decisions[2], 'Auto approved opening the local preview in Safari.');
  assert.deepEqual(earlier.trail.decisions, []);
  assert.equal(recent.trail.decisions.length, 1);
});

test('inspection approval covers only this running preview and has no permanent grant', async () => {
  const { turn } = await setup('codex');
  const { approveInspection } = await import('../src/lib/server/live/preview-approval.ts');
  const service = new AbortController();
  const inspect = (token = 'one') =>
    approveInspection(
      turn,
      { token, signal: service.signal },
      'http://127.0.0.1:4321/',
      'click Gallery',
      false
    );
  for (const selection of [undefined, 'session'] as const) {
    const pending = inspect();
    for (let n = 0; n < 120 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    assert.equal(card.local?.preview, 'inspect-preview');
    assert.match(JSON.stringify(card.fields), /click Gallery/);
    assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, 'always'), false);
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, selection));
    assert.ok(await pending);
  }
  assert.ok(await inspect());
  await decline(inspect('two'), 'inspect-preview');
  service.abort();
  assert.equal(await inspect(), false);
});

test('supervision requires inspection review for each private setting', async () => {
  await setup('claude');
  const { supervise, previewInspectInfo } = await import('../src/lib/server/live/dev-server.ts');
  const secret = 'fixture' + '-value';
  for (const settings of [
    {},
    { trusted: true },
    { internet: true },
    { files: ['private.txt'] },
    { variables: { KEY: secret, OTHER: 'short' + 'er' } }
  ]) {
    const run = supervise(session, { command, port: 4321 }, async () => true, {
      workerBindings: false,
      variables: {},
      ...settings
    });
    try {
      const info = previewInspectInfo(session.id, 4321);
      assert.equal(info?.review, !!Object.keys(settings).length);
      assert.equal(info?.overlap, settings.variables ? secret.length : 0);
      assert.equal(info?.mask(secret), settings.variables ? '[private]' : secret);
      assert.equal(previewInspectInfo('other', 4321), undefined);
    } finally {
      await new Promise<void>((resolve) => setImmediate(resolve));
      run.controller.abort();
      await run.done;
    }
    assert.equal(previewInspectInfo(session.id, 4321), undefined);
  }
});

test('preview MCP images follow the read gate and share reply slots only on request', async () => {
  const { turn: base, chat, mem } = await setup('claude');
  const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
  const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
  const { usePreviewInspectRunner } = await import('../src/lib/server/live/preview-inspect.ts');
  const access = {
    agent: base.agent,
    sources: {},
    folders: [],
    liveReads: true,
    liveWrites: true,
    aiReadsText: true
  };
  const turn = openTurn({
    agent: base.agent,
    chat,
    access,
    firstLine: 1,
    now: new Date(),
    question: prompt
  })!;
  turn.write = base.write;
  turn.mode = base.mode;
  let shown = 0,
    captured = 0;
  turn.imageSlots = 1;
  turn.showImage = () => {
    shown++;
    return true;
  };
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  usePreviewInspectRunner(async (req) => {
    captured++;
    writeFileSync(req.output, Buffer.from(png, 'base64'));
    return '{"path":"/","title":"Invented title"}';
  });
  const serverCall = async (show = false, action = 'inspect') => {
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'dev_server', arguments: { action, port: 4321, show } }
        })
      })
    );
    return (await response.json()).result;
  };
  try {
    revision = 'a'.repeat(40);
    await checkoutPull(base, 829);
    const started = await manageServer(base, { action: 'start', command, port: 4321 });
    assert.equal(started.actionOutcome, 'changed', started.notes.join(' '));
    const inspect = (show = false) => serverCall(show);
    const result = await inspect();
    assert.equal(result._meta?.['uuli/outcome'], 'read', JSON.stringify(result));
    assert.match(result.content[0].text, /their_words/);
    assert.equal(result.content[1].data, png);
    assert.equal(result.content[1].mimeType, 'image/png');
    assert.ok(!turn.made?.length);
    assert.equal(shown, 0);
    await inspect(true);
    await inspect(true);
    assert.equal(shown, 1);
    await mem.setSetting('access', { ...access, aiReadsText: false });
    assert.ok((await inspect(true)).isError);
    assert.equal(captured, 3);
    await mem.setSetting('access', access);
    turn.imageSlots = 8;
    for (const failure of ['withheld', 'ledger']) {
      holdReport = failure === 'withheld';
      const broken =
        failure === 'ledger'
          ? mock.method(Object.getPrototypeOf(mem), 'startEgress', async () => {
              throw Error('test');
            })
          : undefined;
      try {
        const refused = await inspect(true);
        assert.ok(refused.isError, failure);
        assert.doesNotMatch(JSON.stringify(refused), /Invented title|image\/png/);
        assert.ok(!JSON.stringify(refused).includes(png));
        assert.equal(shown, 1);
      } finally {
        holdReport = false;
        broken?.mock.restore();
      }
    }
    assert.equal(captured, 5);
    for (const action of ['open', 'close', 'open']) {
      turn.write!.previewIntent = previewIntent(action + ' the preview');
      const response = await serverCall(false, action);
      assert.equal(response._meta?.['uuli/outcome'], 'changed', JSON.stringify(response));
      const { previewRequests } = await import('../src/lib/server/live/dev-server.ts');
      assert.equal(previewRequests().find((r) => r.chat === chat)?.action, action);
    }
  } finally {
    revision = 'b'.repeat(40);
    usePreviewInspectRunner();
    closeTurn(turn);
    await stopPreview(session.id);
  }
});

test('a result never inherits a similar app from a different checkout', async () => {
  const { turn, chat, mem } = await setup('codex', '');
  const { db } = mem;
  const { checkoutIdentity } = await import('../src/lib/server/live/checkout-identity.ts');
  const { treeKey } = await import('../src/lib/server/folder-defaults.ts');
  const { startSession, stopSession, sessionOf } =
    await import('../src/lib/server/live/session.ts');
  const { controlPreview } = await import('../src/lib/server/live/result-preview.ts');
  const { workflowResults } = await import('../src/lib/server/workflows/results.ts');
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  const source = join(home, 'Orchard preview');
  const common = join(source, '.git');
  const entry = '<script type="module" src="./main.js"></script>';
  function checkout(name: string) {
    const folder = join(home, 'Uuli Worktrees', name);
    const registration = join(common, 'worktrees', name);
    const branch = 'uuli/' + name;
    mkdirSync(registration, { recursive: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.git'), 'gitdir: ' + registration + '\n');
    writeFileSync(join(registration, 'gitdir'), join(folder, '.git') + '\n');
    writeFileSync(join(registration, 'commondir'), '../..\n');
    writeFileSync(join(registration, 'HEAD'), 'ref: refs/heads/' + branch + '\n');
    writeFileSync(join(folder, 'index.html'), entry);
    writeFileSync(join(folder, 'main.js'), 'export const title="Orchard";');
    writeFileSync(
      join(folder, 'style.css'),
      'body {color:' + (name === 'live' ? 'green' : 'red') + '}'
    );
    return {
      folder,
      branch,
      common,
      source,
      identity: { folder: checkoutIdentity(folder), common: checkoutIdentity(common) }
    };
  }
  const parent = checkout('live'),
    result = checkout('combined');
  const created = startSession(chat, parent.folder, { folders: [] }, Date.now(), parent);
  assert.ok(created.ok);
  session = { ...created.session, commandsFine: true };
  turn.write!.session = session;
  assert.equal(sessionOf(chat)?.id, session.id);
  const child = (await createChat({ context: 'handoff:' + chat })).id;
  await mem.setSetting(treeKey(child), result);
  const run = 'orchard-run',
    line = 'orchard-summary',
    task = 'orchard-merge';
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,status,title,stages) values($1,$2,'running','Orchard',$3)",
    [run, chat, JSON.stringify([{ id: task, project: source, integrate: true }])]
  );
  const snapshot = {
    worktreePath: result.folder,
    branch: result.branch,
    commit: revision,
    diffStats: { files: ['index.html', 'main.js', 'style.css'] }
  };
  await db.query(
    "insert into workflow_tasks(id,run_id,stage_id,child_chat_id,status,title,brief,target,workspace,receipt,finished_at) values($1,$2,$1,$3,'completed','Combine','Combine','{}',$4,'{}',now())",
    [task, run, child, JSON.stringify({ checkout: result.folder, snapshot, integrated: true })]
  );
  const card = async (verify = false) => (await workflowResults(chat, line, verify))[0]?.copy;
  const attempt = () => controlPreview(chat, line, task, 'preview');
  const req = { action: 'start' as const, port: 4321, command: 'npm run dev' };
  const launch = manageServer(turn, req);
  try {
    for (let i = 0; i < 120 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 10));
    const first = permitAsks()[0];
    assert.equal(first?.local?.preview, 'dev-server');
    await db.query("update workflow_runs set status='completed',updated_at=now() where id=$1", [
      run
    ]);
    await db.query(
      "insert into workflow_events(id,run_id,kind,payload) values($1,$2,'parent_summary',$3)",
      [line, run, JSON.stringify({ state: 'posted' })]
    );
    await db.query(
      "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','Done',$3)",
      [line, chat, JSON.stringify({ runs: [{ id: run }] })]
    );
    assert.equal((await card())?.starting, false);
    assert.equal((await card())?.needsSetup, true);
    assert.equal(await attempt(), 'unverified');
    assert.equal(permitAsks().length, 1);
    assert.ok(answerPermit(first.id, first.code, true));
    assert.equal((await launch).actionOutcome, 'changed');
    const live = await card(true);
    assert.ok(live);
    assert.equal(live.preview, undefined);
    const parentUrl = 'http://127.0.0.1:4321/';
    const { POST } = await import('../src/routes/api/chats/[id]/preview/+server.ts');
    const openView = (url: string, owner = chat) =>
      POST({
        params: { id: owner },
        request: new Request('http://127.0.0.1/api/chats/' + owner + '/preview', {
          method: 'POST',
          body: JSON.stringify({ target: { line, task, url }, check: false })
        })
      } as Parameters<typeof POST>[0]);
    await assert.rejects(openView(parentUrl), { status: 409 });
    await assert.rejects(openView('http://127.0.0.1:4322/'), { status: 409 });
    await assert.rejects(openView(parentUrl, child), { status: 409 });
    assert.equal(live.control, undefined);
    assert.equal(live.staticPreview, undefined);
    assert.equal(await attempt(), 'unverified');
    assert.equal(await controlPreview(chat, line, task, 'stop', session.id), 'unavailable');
    assert.equal(await controlPreview(chat, line, task, 'restart', session.id), 'unavailable');
    assert.equal(running, true);
    assert.equal(permitAsks().length, 0);
    // A manifest is not a launch instruction, even for a known framework.
    writeFileSync(
      join(result.folder, 'package.json'),
      JSON.stringify({ scripts: { dev: 'vite' } })
    );
    assert.equal(await attempt(), 'unverified');
    assert.equal(permitAsks().length, 0);
    stopSession(chat);
    assert.equal((await card())?.preview, undefined);
  } finally {
    clean = true;
    for (const pending of permitAsks())
      if (pending.chat === chat) answerPermit(pending.id, pending.code, false);
    await launch;
    await stopPreview(session.id);
    stopSession(chat);
  }
});

test('linked previews keep an approved server through an editing session and stop on archive', async () => {
  const { turn: base, mem, chat } = await setup('claude', 'Can you launch my moog?');
  const { createFolder, moveChats, archiveChats } = await import('#lib/server/chat-folders.ts');
  const { saveDefaults, projectKey } = await import('#lib/server/folder-defaults.ts');
  const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const { usePreviewInspectRunner } = await import('#lib/server/live/preview-inspect.ts');
  const { previewRows, previewRequests } = await import('#lib/server/live/dev-server.ts');
  const source = join(realpathSync(root), 'home', 'Moog');
  mkdirSync(join(source, '.git'), { recursive: true });
  mkdirSync(join(source, 'node_modules'), { recursive: true });
  const project = '~/Moog';
  const folder = (await createFolder('Moog'))!.id;
  await saveDefaults(folder, {
    project,
    isolated: true,
    development: {
      launches: [
        {
          name: 'Moog keyboard',
          browser: 'Default',
          access: 'ask',
          install: '',
          services: [
            { name: 'Site', port: 4321, command: 'npm run dev', files: [], credentials: [] }
          ]
        }
      ]
    }
  });
  await moveChats([chat], folder);
  await mem.setSetting(projectKey(chat), project);
  await mem.setSetting(chatChoiceKey(chat), {
    profile: idOf(base.agent),
    mode: 'auto',
    autoProject: project
  });
  const access = {
    agent: base.agent,
    sources: {},
    folders: [],
    liveReads: true,
    liveWrites: true,
    aiReadsText: true
  };
  await mem.setSetting('access', access);
  const line = crypto.randomUUID();
  await mem.db.query(
    "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you','Launch Moog')",
    [line, chat]
  );
  const turn = openTurn({
    list: { chat, line, done: [], own: { text: 'Launch Moog', sentences: [], quoted: [] } },
    agent: base.agent,
    chat,
    access,
    mode: 'auto',
    firstLine: 1,
    now: new Date()
  })!;
  const scopes = await import('#lib/server/live/preview-session.ts');
  const lease = await scopes.linkedPreview(chat, base.agent);
  if (lease) turn.projectPreview = { ...base.write!, session: lease };
  async function rpc(action?: string, tool = 'dev_server') {
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: action ? 'tools/call' : 'tools/list',
          params: action
            ? {
                name: tool,
                arguments:
                  tool === 'folder_settings'
                    ? { action }
                    : action === 'start' || action === 'restart'
                      ? { action, configuration: 'Moog keyboard' }
                      : action === 'open'
                        ? { action, port: 4321, browser: 'Microsoft Edge' }
                        : { action, port: 4321 }
              }
            : {}
        })
      })
    );
    return (await response.json()).result;
  }

  let previewRequest: string | undefined;
  async function approved(action: string, kind = 'dev-server') {
    const result = rpc(action);
    for (let n = 0; n < 200 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 10));
    const card = permitAsks()[0];
    if (!card) assert.fail(JSON.stringify(await result));
    assert.equal(card.local?.preview, kind);
    previewRequest = card.local?.previewRequest;
    assert.ok(answerPermit(card.id, card.code, true));
    return result;
  }
  try {
    const names = (await rpc()).tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes('dev_server'));
    assert.ok(names.includes('folder_settings'));
    assert.match(JSON.stringify(await rpc('inspect', 'folder_settings')), /Moog keyboard/);
    assert.match(JSON.stringify(await rpc('propose', 'folder_settings')), /Only inspect/);
    assert.ok(lease);
    assert.equal(lease.folder, source);
    assert.ok(!lease.worktree && !lease.commandsFine && !lease.commitsFine);
    assert.ok(
      !names.some((n: string) =>
        ['run_command', 'write_file', 'commit', 'offer_work_session'].includes(n)
      )
    );
    await decline(rpc('start'), 'dev-server');
    assert.equal(running, false);
    turn.projectPreview!.previewIntent = undefined;
    await approved('start');
    assert.equal(running, true);
    assert.match(JSON.stringify(await rpc('status')), /Ready/);
    assert.equal(previewRows().find((r) => r.chat === chat)?.session, lease.id);
    usePreviewInspectRunner(async (req) => {
      writeFileSync(
        req.output,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
          'base64'
        )
      );
      return '{"path":"/","title":"Garden"}';
    });
    const inspected = await rpc('inspect');
    assert.equal(inspected.content[1]?.type, 'image', JSON.stringify(inspected));

    assert.match(JSON.stringify(await rpc('logs')), /SyntaxError/);
    // An AI-supplied browser alone cannot redirect the user's in-app request.
    const before = calls.length;
    for (const action of ['open', 'close']) {
      await approved(action, action + '-preview');
      const request = previewRequests().find((r) => r.chat === chat);
      assert.ok(previewRequest);
      assert.equal(request?.id, previewRequest);
      assert.equal(request?.action, action);
      assert.equal(request?.session, lease.id);
      assert.equal(request?.port, 4321);
      assert.equal(running, true);
      assert.equal(calls.length, before);
    }
    turn.projectPreview!.typed = 'Open in Microsoft Edge';
    await approved('open', 'open-preview');
    assert.match(calls.at(-1)!, /127.0.0.1:4321/);
    await approved('restart');
    assert.equal(running, true);
    session = { ...session, id: crypto.randomUUID() };
    assert.ok(await scopes.ownsProjectPreview(chat, lease.id));
    assert.ok(!(await scopes.ownsProjectPreview(chat, session.id)));
    await rpc('stop');
    assert.equal(running, false);
    await approved('start');
    assert.equal(running, true);
    await archiveChats([chat]);
    assert.equal(running, false);
    assert.ok(!(await scopes.ownsProjectPreview(chat, lease.id)));
  } finally {
    usePreviewInspectRunner();
    closeTurn(turn);
    if (lease) await stopPreview(lease.id);
  }
});

test('Auto verification starts an offline preview without an explicit launch request', async () => {
  const { turn } = await setup('codex', 'Verify the layout.');
  session.preset!.commands = true;
  const start = { kind: 'dev-server', command, port: 4321, restart: false } as const;
  assert.equal(await approvePreview(turn, start, 'Preview?', 'Check', {}), 'auto');
  assert.equal(permitAsks().length, 0);
  await decline(
    approvePreview(turn, { ...start, internet: true }, 'Preview?', 'Check', {}),
    'dev-server'
  );
  assert.equal(await approvePreview(turn, start, 'Preview?', 'Check', {}), false);
});
