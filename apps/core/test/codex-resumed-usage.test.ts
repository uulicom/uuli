// A continued Codex chat, from `callAi` through the app-server driver into the ledger and its cost.
// Codex reports a thread's running total, so each row must hold its own turn alone or no count.
import assert from 'node:assert/strict';
import fs, { mkdirSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { after, beforeEach, mock, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import type { DriverHost } from '../src/lib/server/ai/chat-driver.ts';
import type { HeardTurn } from '../src/lib/server/chat/history.ts';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('codex-resumed', { closeMemory: true });
// The stand-in app needs only a disposable working folder. No login or live token is in it.
const makeTemp = fs.mkdtempSync;
mock.method(fs, 'mkdtempSync', (prefix: string, options: BufferEncoding) =>
  makeTemp(prefix.includes('uuli-ai-') ? join(root, 'fixture-') : prefix, options)
);
syncBuiltinESMExports();
const env = { UULI_APP: '1', VITE_UULI_DESKTOP_DEV: 'daily' };
const kept = Object.keys(env).map((key) => [key, process.env[key]] as const);
Object.assign(process.env, env);

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { plainHistory, retireThread } = await import('../src/lib/server/ai/continuity.ts');
const { openTurn } = await import('../src/lib/server/live/turn.ts');
const { parseCatalog } = await import('../src/lib/server/ai/prices.ts');
const { costReport } = await import('../src/lib/server/ai/usage-cost.ts');
const { sealedAsk } = await import('./fake-cli.ts');

const profileDir = join(root, 'codex');
const folder = join(root, 'Garden');
for (const dir of [profileDir, folder]) mkdirSync(dir);
writeFileSync(join(profileDir, 'auth.json'), '{}');
const agent = { cli: 'codex' as const, profileDir };
const access: AccessChoice = {
  agent,
  aiReadsText: true,
  sources: {},
  folders: [],
  liveReads: true
};
const mem = await memory();

after(() => {
  useCliRunner(null);
  for (const [key, value] of kept) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  mock.restoreAll();
  syncBuiltinESMExports();
});
beforeEach(async () => {
  await mem.db.query('delete from egress');
  await mem.setSetting('access', access);
});

type Totals = {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};
type Frame = { id?: number; method?: string; params: Record<string, unknown> };
const FIRST = {
  inputTokens: 1000,
  cachedInputTokens: 600,
  outputTokens: 100,
  totalTokens: 1100
};
// The same thread one turn later: 1,500 in (1,200 of it cached) and 150 out are new.
const SECOND = {
  inputTokens: 2500,
  cachedInputTokens: 1800,
  outputTokens: 250,
  totalTokens: 2750
};

/** A stand-in app-server that reports `totals`, one thread total for each turn, in order. */
function appServer(totals: Totals[], opts: { native?: boolean; lost?: boolean } = {}) {
  const methods: string[] = [];
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = { stdin, stdout, exitCode: null, signalCode: null };
  let started = 0;
  let turns = 0;
  const send = (frame: object) => stdout.write(JSON.stringify(frame) + '\n');
  const policy = opts.native
    ? {
        approvalsReviewer: 'auto_review',
        sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: [folder] }
      }
    : { approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false } };
  createInterface({ input: stdin }).on('line', (line) => {
    const { id, method = '' } = JSON.parse(line) as Frame;
    methods.push(method);
    if (method === 'initialize') send({ id, result: {} });
    else if (method === 'config/read')
      send({
        id,
        result: {
          config: {
            features: { tool_call_mcp_elicitation: true },
            apps: { _default: { default_tools_approval_mode: 'prompt' } }
          }
        }
      });
    else if (method === 'thread/resume' && opts.lost)
      send({ id, error: { message: 'missing rollout' } });
    else if (method === 'thread/start' || method === 'thread/resume')
      send({
        id,
        result: {
          thread: { id: 'thread', ephemeral: !opts.native },
          cwd: folder,
          approvalPolicy: 'on-request',
          ...policy
        }
      });
    else if (method === 'turn/start') {
      const turn = { id: 'turn-' + ++turns };
      const at = { threadId: 'thread', turnId: turn.id };
      const total = totals[turns - 1];
      send({ id, result: { turn } });
      send({ method: 'turn/started', params: { ...at, turn } });
      send({
        method: 'item/completed',
        params: {
          ...at,
          item: {
            id: 'answer-' + turns,
            type: 'agentMessage',
            text: JSON.stringify({ answer: 'Answer ' + turns, sources: [] })
          }
        }
      });
      send({ method: 'thread/tokenUsage/updated', params: { ...at, tokenUsage: { total } } });
      send({
        method: 'turn/completed',
        params: { ...at, turn: { ...turn, status: 'completed' } }
      });
    } else if (id !== undefined) send({ id, error: { message: 'not in this stand-in' } });
  });
  useCliRunner(async (run) => {
    assert.ok(run.driver);
    assert.equal(run.args[0], 'app-server');
    const events: string[] = [];
    const ok = await run.driver({
      start: (() => {
        started++;
        return child;
      }) as unknown as DriverHost['start'],
      detach: () => () => {},
      signal: new AbortController().signal,
      env: {},
      executable: process.execPath,
      emit: (event) => {
        events.push(JSON.stringify(event));
        run.onLine?.(JSON.stringify(event));
      }
    });
    return { code: ok ? 0 : 1, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  return { methods, starts: () => started };
}

const schema = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    sources: { type: 'array', items: { type: 'integer' } }
  },
  required: ['answer', 'sources'],
  additionalProperties: false
};

async function say(
  chat: string,
  question: string,
  opts: {
    history?: HeardTurn[];
    native?: import('../src/lib/server/ai/native-work.ts').NativeWork;
  } = {}
) {
  const history = opts.history ?? [];
  const live = openTurn({
    chat,
    mode: 'auto',
    agent,
    access,
    question,
    firstLine: 1,
    now: new Date()
  })!;
  if (opts.native) live.native = opts.native;
  const lines = plainHistory(history, 'codex');
  let reused = false;
  const result = await callAi<{ answer: string }>({
    ...(await sealedAsk('chat', 'Help.', (lines ? lines + '\n\n' : '') + 'Question: ' + question)),
    agent,
    model: 'sample-1',
    permit: { scope: 'chat:' + chat, chat, where: 'A chat' },
    live,
    schema,
    ms: 5000,
    plainTurns: history,
    onThreadReuse: () => {
      reused = true;
    }
  });
  assert.ok(result.ok, JSON.stringify(result));
  return { answer: result.value.answer, tokens: result.tokens, reused };
}

/** What the ledger holds, oldest first: in, cached, out, total and the mark. */
async function saved() {
  const { rows } = await mem.db.query<Record<string, unknown>>(
    `select input_tokens, cache_read_tokens, output_tokens, tokens, turn_only
     from egress where purpose = 'chat' order by seq`
  );
  return rows.map((r) => Object.values(r));
}

const rate = { input: '10', cacheRead: '1', cacheWrite5m: '10', cacheWrite1h: '10', output: '50' };
/** The estimate for what the ledger holds, at invented prices. */
async function cost() {
  const catalog = parseCatalog({
    schema: 1,
    version: 1,
    published: '2026-08-01',
    currency: 'USD',
    entries: [
      {
        provider: 'codex',
        name: 'Sample',
        models: ['sample-1'],
        basis: 'announced',
        from: '2026-01-01',
        tiers: [{ maxPrompt: null, ...rate }],
        sources: [{ url: 'https://prices.example/models', checked: '2026-05-01' }]
      }
    ]
  });
  return (await costReport('24h', new Date(Date.now() + 1000), [catalog])).totals;
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

/** Two turns of one chat on one live app-server thread. */
async function followUp(chat: string, totals: Totals[]) {
  const server = appServer(totals);
  try {
    const first = await say(chat, 'hello');
    assert.deepEqual([first.answer, first.reused], ['Answer 1', false]);
    const second = await say(chat, 'again', {
      history: [
        { role: 'you', text: 'hello' },
        { role: 'uuli', text: first.answer, provider: 'codex' }
      ]
    });
    assert.deepEqual([second.answer, second.reused], ['Answer 2', true]);
    // One process and one thread served both, so the second total includes the first turn.
    assert.equal(server.starts(), 1);
    assert.deepEqual(
      server.methods.filter((m) => /^(thread|turn)\//.test(m)),
      ['thread/start', 'turn/start', 'turn/start']
    );
    return second;
  } finally {
    retireThread(chat);
  }
}

test('a follow-up on a live Codex thread saves and prices only its own turn', async () => {
  const second = await followUp('known', [FIRST, SECOND]);
  assert.equal(second.tokens, 1650);
  assert.deepEqual(await saved(), [
    [1000, 600, 100, 1100, true],
    [1500, 1200, 150, 1650, true]
  ]);
  const totals = await cost();
  assert.deepEqual([totals.requests, totals.priced, totals.unsureTokens], [2, 2, 0]);
  // Together the two rows are the thread's last total once: 700 fresh, 1,800 cached and 250 out.
  assert.equal(totals.tokens, SECOND.totalTokens);
  near(totals.low, (700 * 10 + 1800 * 1 + 250 * 50) / 1e6);
  near(totals.high, totals.low);
});

test('a count the earlier turn did not report is left empty, and the follow-up is not priced', async () => {
  const { outputTokens: _, ...partial } = FIRST;
  await followUp('partial', [partial, SECOND]);
  assert.deepEqual((await saved())[1], [1500, 1200, null, 1650, true]);
  const totals = await cost();
  assert.deepEqual([totals.priced, totals.unpriced.split, totals.high], [0, 2, 0]);
});

for (const lost of [false, true])
  test(
    lost
      ? 'a saved Codex thread that is gone starts again at zero, so its count is whole'
      : 'a saved Codex thread resumed with no earlier total saves no count and no price',
    async () => {
      const server = appServer([SECOND], { native: true, lost });
      let accepted = '';
      await say('native', 'again', {
        native: {
          trusted: true,
          provider: 'codex',
          folder,
          current: () => true,
          command: async () => false,
          review: async () => {},
          connection: () => false,
          addConnection: () => false,
          thread: {
            resume: 'thread',
            prompt: 'again',
            accept: (id) => {
              accepted = id;
            },
            finish: async () => {}
          }
        }
      });
      assert.equal(accepted, 'thread');
      assert.deepEqual(
        server.methods.filter((m) => /^(thread|turn)\//.test(m)),
        ['thread/resume', ...(lost ? ['thread/start'] : []), 'turn/start']
      );
      assert.deepEqual(await saved(), [
        lost ? [2500, 1800, 250, 2750, true] : [null, null, null, null, true]
      ]);
      const totals = await cost();
      assert.deepEqual(
        [totals.requests, totals.priced, totals.unpriced.uncounted, totals.tokens],
        lost ? [1, 1, 0, 2750] : [1, 0, 1, 0]
      );
      if (!lost) assert.equal(totals.high, 0);
    }
  );
