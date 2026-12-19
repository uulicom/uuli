import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import type { Session } from '../src/lib/server/live/session.ts';
import { previewIntent, previewCommand } from '../src/lib/server/live/preview-intent.ts';

useThrowawayHome('auto-local-preview');
const platform = await import('@uuli/platform');
let running = false;
const calls: string[] = [];
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    run: async (cmd: string) => {
      if (cmd === '/usr/sbin/lsof')
        return { stdout: running ? 'p123\ng123\nn127.0.0.1:4321\n' : '' };
      if (cmd === '/usr/bin/curl') return { ok: true, stdout: '200' };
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
      preview: { onGroup: (pid: number) => void };
      signal: AbortSignal;
    }) => {
      running = true;
      calls.push('server');
      preview.onGroup(123);
      return new Promise((resolve) =>
        signal.addEventListener('abort', () => {
          running = false;
          resolve({ started: true, code: 0 });
        })
      );
    }
  }
});
const mac = await import('../src/lib/server/live/mac-command.ts');
const trees = await import('../src/lib/server/live/worktree.ts');
const mode = await import('../src/lib/server/live/mode.ts');
let session: Session;
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/mode.ts', {
  exports: { ...mode, effectiveSession: async () => session }
});
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...trees,
    pristine: async () => true,
    checkoutFetched: async () => true
  }
});
mock.module('../src/lib/server/live/github.ts', {
  exports: {
    origin: async () => 'orchard/maps',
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
const { manageServer, stopPreview } = await import('../src/lib/server/live/dev-server.ts');
const { requestBrowser } = await import('../src/lib/server/live/preview-browser.ts');
const { approvePreview, previewAllowed } =
  await import('../src/lib/server/live/preview-approval.ts');
const prompt =
  'Pull PR #829, install dependencies, start the marketing server on port 4321 and open it in Microsoft Edge.';
const command = 'cd apps/site && npm run dev -- --host 127.0.0.1 --port 4321 --strictPort';
test('only direct, unambiguous requests confer preview permissions', () => {
  assert.deepEqual(previewIntent(prompt), {
    pr: 829,
    server: 'start',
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
  assert.deepEqual(previewIntent('Open the preview'), { browser: 'Default' });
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
      } finally {
        await stopPreview(session.id);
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
  await check({ kind: 'checkout-pr', number: 830, repo: 'orchard/maps' });
  await check({ kind: 'checkout-pr', number: 829, repo: 'orchard/maps' });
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
