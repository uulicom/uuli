// The "your AI app's own setup" option in Settings: what the tools route says about it while Uuli
// reads what the installed app can do, and how it saves. The app is a stand-in whose answer the
// test releases, in a throwaway home and memory.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, afterEach, before, describe, mock, test } from 'node:test';
import type { AccessChoice, AgentChoice, DetectedAgent } from '@uuli/contract';
import type { FakeAnswer } from './fake-cli.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('own-setup');

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { agentFromPick, OWN_SETUP_RETRY_MS, ownSetupFlags, ownSetupNow } =
  await import('../src/lib/server/agent-tools.ts');
const { GET, POST } = await import('../src/routes/api/agent-tools/+server.ts');
const { fakeCli } = await import('./fake-cli.ts');

const NEW_APP: AgentChoice = { cli: 'claude', profileDir: join(dir, 'login', '.claude-new') };
const OLD_APP: AgentChoice = { cli: 'claude', profileDir: join(dir, 'login', '.claude-old') };
const HELP_WITH =
  'Options:\n  -p, --print  Print the answer\n  --safe-mode  Start with all customizations disabled\n';
const HELP_WITHOUT = 'Options:\n  -p, --print  Print the answer\n';

/** Each login's `--help`, answered only when the test lets it go. */
const releases = new Map<string | undefined, () => void>();
const cli = fakeCli(
  (run) =>
    new Promise((answer) =>
      releases.set(run.agent.profileDir, () =>
        answer({ stdout: run.agent.profileDir === NEW_APP.profileDir ? HELP_WITH : HELP_WITHOUT })
      )
    ),
  { answersProbes: true }
);
before(() => useCliRunner(cli.runner));
after(() => useCliRunner(null));

type Answer = {
  picked: boolean;
  on: boolean;
  ownSetup: { cli: string; on: boolean; available: boolean | null } | null;
};
const read = async (): Promise<Answer> =>
  (await (
    await GET({ url: new URL('http://127.0.0.1/api/agent-tools') } as Parameters<typeof GET>[0])
  ).json()) as Answer;
const post = (body: unknown) =>
  POST({
    request: new Request('http://127.0.0.1/api/agent-tools', {
      method: 'POST',
      body: JSON.stringify(body)
    })
  } as Parameters<typeof POST>[0]);
const access = async () => (await (await memory()).getSetting<AccessChoice>('access'))!;
const pick = async (agent: AgentChoice | undefined) =>
  (await memory()).setSetting('access', { ...(await access()), agent });

before(async () => {
  const start: AccessChoice = { sources: {}, folders: [], agent: NEW_APP, agentTools: true };
  await (await memory()).setSetting('access', start);
});

test(
  'the option is off by default, and says it is checking without waiting on the app',
  { timeout: 5000 },
  async () => {
    assert.deepEqual((await read()).ownSetup, { cli: 'claude', on: false, available: null });
    assert.deepEqual(
      cli.all.map((r) => [r.agent.profileDir, r.args]),
      [[NEW_APP.profileDir, ['--help']]]
    );
  }
);

test('once the app lists --safe-mode, the option is available', async () => {
  releases.get(NEW_APP.profileDir)!();
  await ownSetupFlags(NEW_APP);
  assert.deepEqual((await read()).ownSetup, { cli: 'claude', on: false, available: true });
});

test('turning it on saves on its own and leaves the tools switch as it was', async () => {
  assert.equal((await post({ ownSetup: true })).status, 200);
  assert.equal((await read()).ownSetup?.on, true);
  assert.equal((await access()).agentTools, true);
  assert.equal((await access()).agentOwnSetup, true);
});

test('turning the tools off leaves the option as it was', async () => {
  await post({ on: false });
  assert.equal((await access()).agentTools, false);
  assert.equal((await access()).agentOwnSetup, true);
  await post({ on: true, ownSetup: false });
  assert.equal((await access()).agentTools, true);
  assert.equal((await access()).agentOwnSetup, false);
});

test('a value that is not true or false is refused and nothing changes', async () => {
  await assert.rejects(post({ ownSetup: 'no' }), (e: { status?: number }) => e.status === 400);
  assert.equal((await access()).agentOwnSetup, false);
});

test(
  'an app whose help lacks the flag shows the option unavailable once its read lands',
  { timeout: 5000 },
  async () => {
    await pick(OLD_APP);
    assert.equal((await read()).ownSetup?.available, null);
    releases.get(OLD_APP.profileDir)!();
    await ownSetupFlags(OLD_APP);
    assert.deepEqual((await read()).ownSetup, { cli: 'claude', on: false, available: false });
  }
);

test('Uuli answers with takes only an AI this Mac has, or None', async () => {
  const detected: DetectedAgent[] = [
    {
      cli: 'claude',
      label: 'Claude Code',
      version: '2.0.0',
      path: '/bin/claude',
      profiles: [
        { dir: '/h/.claude', label: 'Default', account: null },
        { dir: '/h/.claude-work', label: 'Work', account: null }
      ]
    },
    {
      cli: 'codex',
      label: 'Codex',
      version: null,
      path: null,
      profiles: [{ dir: '/h/.codex', label: 'Default', account: null }]
    }
  ];
  assert.deepEqual(agentFromPick(null, detected), { agent: null });
  assert.deepEqual(agentFromPick({ cli: 'claude', profileDir: '/h/.claude-work' }, detected), {
    agent: { cli: 'claude', profileDir: '/h/.claude-work' }
  });
  for (const asked of [
    // Not installed: the start screen shows no tile for a CLI with no path.
    { cli: 'codex', profileDir: '/h/.codex' },
    { cli: 'claude', profileDir: '/h/.claude-other' },
    { cli: 'gemini', profileDir: '/h/.gemini' },
    { cli: 'claude' },
    { cli: 'claude', profileDir: '/h/.claude', path: '/tmp/x' },
    'claude',
    [],
    42
  ])
    assert.ok('refused' in agentFromPick(asked, detected), JSON.stringify(asked));

  // Through the route: the shape is checked before any AI app is looked for, so none starts here.
  const was = await access();
  const runs = cli.all.length;
  await assert.rejects(post({ agent: 'claude' }), (e: { status?: number }) => e.status === 400);
  assert.deepEqual(await access(), was);
  assert.equal(cli.all.length, runs);
});

test('with no AI picked there is no option to show', async () => {
  await pick(undefined);
  assert.equal((await read()).ownSetup, null);
});

test('picking None removes the stored AI and leaves the tools switch as it was', async () => {
  await (
    await memory()
  ).setSetting('access', {
    ...(await access()),
    agent: OLD_APP,
    agentTools: true
  });
  assert.equal((await post({ agent: null })).status, 200);
  assert.equal('agent' in (await access()), false);
  assert.equal((await access()).agentTools, true);
  assert.equal((await read()).picked, false);
});

describe('a failed read is kept only for its retry window', () => {
  // What Uuli keeps of its read of what the installed AI app can leave out: an answer for good, a
  // read that failed only for its retry window. The app is a stand-in, the clock is mocked, and the
  // home and memory are throwaway.
  before(emptyMemory);

  const HELP_WITH = 'Options:\n  --safe-mode  Start with all customizations disabled\n';
  const HELP_WITHOUT = 'Options:\n  -p, --print  Print the answer\n';

  /** How each login's next `--help` ends: an answer, or an error the stand-in throws. */
  const next = new Map<string, FakeAnswer | Error>();
  const cli = fakeCli(
    (run) => {
      const answer = next.get(run.agent.profileDir ?? '') ?? { stdout: HELP_WITH };
      if (answer instanceof Error) throw answer;
      return answer;
    },
    { answersProbes: true }
  );
  before(() => useCliRunner(cli.runner));
  after(() => useCliRunner(null));
  afterEach(() => mock.timers.reset());

  let n = 0;
  function login(): AgentChoice & { profileDir: string } {
    return { cli: 'claude', profileDir: join(dir, 'login', `.claude-${++n}`) };
  }
  const reads = (agent: AgentChoice) =>
    cli.all.filter((r) => r.agent.profileDir === agent.profileDir).length;

  /** A read that ends as `failure` is kept for its window only; the next use after it reads again. */
  async function keptForTheWindowOnly(failure: FakeAnswer | Error) {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const agent = login();
    next.set(agent.profileDir, failure);
    assert.equal(await ownSetupFlags(agent), null);
    assert.equal(ownSetupNow(agent), 'failed');
    assert.equal(reads(agent), 1);

    next.set(agent.profileDir, { stdout: HELP_WITH });
    mock.timers.tick(OWN_SETUP_RETRY_MS - 1);
    assert.equal(ownSetupNow(agent), 'failed');
    assert.equal(await ownSetupFlags(agent), null);
    assert.equal(reads(agent), 1, 'no read again inside the window');

    mock.timers.tick(1);
    assert.equal(ownSetupNow(agent), 'checking');
    const both = await Promise.all([ownSetupFlags(agent), ownSetupFlags(agent)]);
    assert.deepEqual(both, [['--safe-mode'], ['--safe-mode']]);
    assert.equal(reads(agent), 2, 'one read again, shared by every use while it runs');
    assert.deepEqual(ownSetupNow(agent), ['--safe-mode']);
  }

  test('a read that ended in an error is kept only for its retry window, then read again', async () => {
    await keptForTheWindowOnly({ code: 1 });
    await keptForTheWindowOnly(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
  });

  test('a read that ran past its time limit is kept only for its retry window, then read again', async () => {
    await keptForTheWindowOnly({ timedOut: true });
  });

  test('a read that answered is kept for good, whether the app can leave its setup out or not', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const can = login();
    const cannot = login();
    next.set(cannot.profileDir, { stdout: HELP_WITHOUT });
    assert.deepEqual(await ownSetupFlags(can), ['--safe-mode']);
    assert.equal(await ownSetupFlags(cannot), null);
    mock.timers.tick(OWN_SETUP_RETRY_MS * 3);
    assert.deepEqual(ownSetupNow(can), ['--safe-mode']);
    assert.equal(ownSetupNow(cannot), null);
    assert.deepEqual(await ownSetupFlags(can), ['--safe-mode']);
    assert.equal(await ownSetupFlags(cannot), null);
    assert.equal(reads(can), 1);
    assert.equal(reads(cannot), 1);
  });

  test('Settings is told a read failed, not that the app cannot leave its setup out', async () => {
    const agent = login();
    next.set(agent.profileDir, { timedOut: true });
    const access: AccessChoice = { sources: {}, folders: [], agent };
    await (await memory()).setSetting('access', access);
    const read = async () =>
      (
        (await (
          await GET({ url: new URL('http://127.0.0.1/api/agent-tools') } as Parameters<
            typeof GET
          >[0])
        ).json()) as { ownSetup: { available: unknown } }
      ).ownSetup.available;
    assert.equal(await read(), null);
    await ownSetupFlags(agent);
    assert.equal(await read(), 'failed');
  });
});
