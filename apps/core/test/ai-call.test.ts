import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, AgentChoice, DeepChoice } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';

// A home with no real AI logins in it and a login shell that only leaves a marker, set before
// anything is imported: no case may read the developer's own settings or start their shell.
const root = useThrowawayHome('ai-call');
delete process.env.XAI_API_KEY;
const home = process.env.HOME!;
const marker = join(root, 'login-shell-ran');
mkdirSync(join(home, '.codex'), { recursive: true });
writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.cal]\ncommand = "true"\n');
writeFileSync(join(root, 'shell'), `#!/bin/sh\ntouch '${marker}'\necho /usr/bin\n`);
chmodSync(join(root, 'shell'), 0o755);
// The home a sandbox reads: the login's own files below are found only here.
process.env.UULI_SCAN_HOME = home;
process.env.SHELL = join(root, 'shell');

const { Memory, memory } = await import('@uuli/memory');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { recorded } = await import('../src/lib/server/ai/ledger.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { AI_PURPOSES } = await import('../src/lib/server/ai/purposes.ts');
const { NoAiInSandbox, useCliRunner } = await import('../src/lib/server/ai/run.ts');
const {
  CODEX_BUILTINS_OFF,
  CODEX_MEMORY_OFF,
  CODEX_SYSTEM_CONFIG,
  PERMIT_TOOL,
  TOOLS_RULE,
  ownSetupFlags
} = await import('../src/lib/server/agent-tools.ts');
const permits = await import('../src/lib/server/ai/permits.ts');
const { fakeCli, isProbe, sealedAsk } = await import('./fake-cli.ts');
const { CLAUDE_NO_USER_SETTINGS, NOT_THEIR_LOGIN_RULE, notTheirLoginRule } =
  await import('../src/lib/server/agent-env.ts');
const { forgetOwnerNames } = await import('../src/lib/server/owner.ts');
const { isLiveScratchCopy } = await import('../src/lib/server/homes.ts');
const { setReads } = await import('#lib/server/watch/sweep.ts');
const { GET, POST } = await import('../src/routes/api/watch/+server.ts');
const { AI_READS, nextDeep } = await import('#lib/switches.ts');
const { readsOffLine } = await import('#lib/settings/words.ts');
const { NO_AI, NO_AI_LINE } = await import('#lib/no-ai.ts');
const { writeDraft } = await import('../src/lib/server/drafts.ts');
const { askMirror } = await import('../src/lib/server/mirror.ts');
const { overlayAsk } = await import('../src/lib/server/overlay.ts');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { prepareReply } = await import('../src/lib/server/ready/index.ts');
const { NO_CODEX_SYSTEM_FILES } = await import('./no-codex-system-files.ts');
const await_turn = await import('../src/lib/server/live/turn.ts');
type AiPurpose = import('../src/lib/server/ai/purposes.ts').AiPurpose;
type FakeAnswer = import('./fake-cli.ts').FakeAnswer;
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;

const mem = await memory();

interface Row {
  ok: boolean | null;
  bytes: number;
  tokens: number | null;
  ms: number | null;
}

async function rows(): Promise<Row[]> {
  return (await mem.db.query<Row>('select ok, bytes, tokens, ms from egress order by at, seq'))
    .rows;
}

async function setAccess(extra: Partial<AccessChoice>) {
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    ...extra
  } satisfies AccessChoice);
}

/** Whether `args` holds `seq` as consecutive elements. */
function holds(args: string[], seq: string[]): boolean {
  return args.some((_, i) => seq.every((s, j) => args[i + j] === s));
}

function after1(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

let n = 0;
/** A login of its own per case, so one case's answers about the app never serve another. */
function login(cli: AgentChoice['cli'], files: Record<string, string> = {}): AgentChoice {
  const dir = join(root, `login-${++n}`);
  mkdirSync(dir);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return { cli, profileDir: dir };
}

function install(answer: (run: CliRun) => FakeAnswer | Promise<FakeAnswer>, answersProbes = false) {
  const fake = fakeCli(answer, { answersProbes });
  useCliRunner(fake.runner);
  return fake;
}

/** Exercise the one-shot Make and Change paths. Inline provider calls are tested in chat-driver. */
const ASKS = { permit: { scope: 'chat:test', chat: 'test', where: 'A chat' } };

/** The request every case sends, sealed for `purpose` by a gate of its own. */
const ask = async (purpose: AiPurpose) => ({
  ...(await sealedAsk(purpose, 'You sort.', 'Sort this.')),
  ms: 5000
});

beforeEach(async () => {
  useCliRunner(null);
  await mem.db.query('delete from egress');
  await setAccess({});
});

test('unregistered providers never fall through to a real CLI or a ledger destination', async () => {
  const fake = install(() => ({ text: 'unexpected' }));
  for (const cli of ['local', 'constructor', '__proto__']) {
    const agent = { cli, model: 'local' } as AgentChoice;
    const result = await callAi({ ...(await ask('sort')), agent });
    assert.deepEqual(result, { ok: false, why: 'failed', ledgerId: null });
  }
  assert.equal(fake.runs.length, 0);
  assert.deepEqual(await rows(), []);
});

test('a malformed CLI or a mismatched profile cannot reach the process runner', async () => {
  const { runCli } = await import('../src/lib/server/ai/run.ts');
  const fake = install(() => ({ text: 'unexpected' }));
  for (const cli of ['local', 'codex'] as const) {
    await assert.rejects(
      runCli({
        cli: cli as AgentChoice['cli'],
        agent: { cli: 'claude' },
        args: ['--version'],
        cwd: root,
        input: '',
        ms: 100
      }),
      /Invalid CLI provider/
    );
  }
  assert.equal(fake.runs.length, 0);
});

test('every registered cloud provider stays blocked in Private Mode, even with a local-looking model', async () => {
  const fake = install(() => ({ text: 'unexpected' }));
  const { cloudProviders } = await import('../src/lib/server/gate/provider.ts');
  assert.deepEqual(cloudProviders, ['claude', 'codex', 'grok', 'agy', 'acp']);
  const request = await ask('sort');
  await setAccess({ privateMode: true });
  for (const cli of cloudProviders) {
    const result = await callAi({ ...request, agent: { ...login(cli), model: 'local' } });
    assert.deepEqual(result, { ok: false, why: 'failed', ledgerId: null });
  }
  assert.equal(fake.runs.length, 0);
  assert.deepEqual(await rows(), []);
});

test('a row is written before anything leaves, and nothing leaves without one', async () => {
  let seen: Row[] = [];
  install(async () => {
    seen = await rows();
    return { text: 'ok' };
  });
  const r = await callAi({ ...(await ask('sort')), agent: login('claude') });
  assert.equal(r.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].ok, null);

  const fake = install(() => ({ text: 'ok' }));
  // memory() wraps the database afresh on each call, so the method is replaced for every wrapper.
  const start = Memory.prototype.startEgress;
  Memory.prototype.startEgress = async () => {
    throw new Error('disk full');
  };
  try {
    const failed = await callAi({ ...(await ask('sort')), agent: login('claude') });
    assert.deepEqual(failed, { ok: false, why: 'no-ledger', ledgerId: null });
    assert.equal(fake.runs.length, 0);
  } finally {
    Memory.prototype.startEgress = start;
  }
});

test('Claude cache counts and Codex turn usage reach the ledger separately from bytes', async () => {
  const strings = {
    ...(await sealedAsk('sort', 's'.repeat(100), 'é'.repeat(50))),
    schema: {},
    ms: 5000
  };
  const fake = install(() => ({
    value: {},
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 2,
      cache_read_input_tokens: 3
    }
  }));
  const claude = await callAi({ ...strings, agent: login('claude') });
  assert.equal(claude.ok && claude.tokens, 20);
  assert.deepEqual(
    (await rows()).map((r) => [r.bytes, r.tokens]),
    [[202, 20]]
  );
  const [entry] = await mem.egress({ limit: 1 });
  assert.deepEqual([entry.inputTokens, entry.outputTokens], [15, 5]);
  assert.deepEqual([entry.cacheReadTokens, entry.cacheWriteTokens], [3, 2]);
  const args = fake.runs[0].args;
  assert.ok(holds(args, ['--tools', '']));
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--json-schema'));

  await mem.db.query('delete from egress');
  const codex = await callAi({ ...strings, agent: login('codex') });
  assert.equal(codex.ok, true);
  assert.deepEqual(
    (await rows()).map((r) => [r.bytes, r.tokens]),
    [[202, null]]
  );
  install(() => ({
    value: {},
    stream: [
      {
        type: 'turn.completed',
        usage: { input_tokens: 91, cached_input_tokens: 60, output_tokens: 9 }
      }
    ]
  }));
  const result = await callAi({ ...strings, agent: login('codex') });
  assert.equal(result.ok && result.tokens, 100);
  const [row] = await mem.egress({ limit: 1 });
  assert.deepEqual([row.inputTokens, row.outputTokens, row.tokens], [91, 9, 100]);
  assert.equal(row.cacheReadTokens, 60);
  // Cost estimates trust a Codex count only with this mark.
  const marks = await mem.db.query('select turn_only from egress where id=$1', [row.id]);
  assert.deepEqual(marks.rows, [{ turn_only: true }]);
});

test('every dashboard activity from onboarding, chat and background tasks records Codex usage', async () => {
  const { tokenReport } = await import('#lib/server/ai/usage.ts');
  const agent = login('codex');
  const purposes = ['sort', 'ready', 'reveal', 'ideas', 'buckets', 'read', 'chat'] as const;
  install(() => ({
    value: {},
    stream: [
      { type: 'turn.started' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 47, cached_input_tokens: 17, output_tokens: 3 }
      }
    ]
  }));
  for (const purpose of purposes) {
    const answer = await callAi({ ...(await ask(purpose)), schema: {}, agent });
    assert.ok(answer.ok, purpose);
  }
  const report = await tokenReport('7d');
  const view = report.views.find((v) => v.name === 'Codex')!;
  assert.equal(view.features.length, purposes.length);
  for (const f of view.features) {
    assert.deepEqual(
      [f.requests, f.reported, f.input, f.output, f.tokens],
      [1, 1, 47, 3, 50],
      f.name
    );
  }
  assert.equal(view.totals.tokens, 350);
});

test('Codex can leave optional fields absent in a structured answer', async () => {
  const name = { type: 'string', enum: ['kite'] };
  const note = { type: ['string', 'null'] };
  const entry = { type: 'object', properties: { name, note }, required: ['note'] };
  const entries = { type: 'array', items: entry };
  const schema = { type: 'object', properties: { entries, extra: note }, required: ['entries'] };
  const strictEntry = {
    ...entry,
    properties: { name: { anyOf: [name, { type: 'null' }] }, note },
    required: ['name', 'note'],
    additionalProperties: false
  };
  const strict = {
    ...schema,
    properties: { entries: { ...entries, items: strictEntry }, extra: note },
    required: ['entries', 'extra'],
    additionalProperties: false
  };
  const expected = { entries: [{ note: null }, { name: 'kite', note: 'wind' }], extra: null };
  install((run) => {
    if (run.cli === 'claude') {
      assert.deepEqual(JSON.parse(after1(run.args, '--json-schema')!), schema);
      return { value: expected };
    }
    const sent = JSON.parse(readFileSync(after1(run.args, '--output-schema')!, 'utf8'));
    assert.deepEqual(sent, strict);
    return { value: { ...expected, entries: [{ name: null, note: null }, expected.entries[1]] } };
  });
  for (const cli of ['codex', 'claude'] as const) {
    const result = await callAi({ ...(await ask('reveal')), agent: login(cli), schema });
    assert.deepEqual(result.ok && result.value, expected);
  }
});

test("neither AI app loads Uuli's own server, and Codex runs without its built-in tools", async () => {
  // Claude's server settings, read while its call runs: the file is gone once the call ends.
  const configs: string[] = [];
  const fake = install((run) => {
    if (isProbe(run)) return { stdout: 'Usage\n' };
    const path = after1(run.args, '--mcp-config');
    if (path) configs.push(readFileSync(path, 'utf8'));
    return { text: 'ok' };
  });
  const codex = login('codex', {
    'config.toml':
      '[mcp_servers.uuli]\ncommand = "true"\n\n[mcp_servers.cal]\ncommand = "true"\n\n[mcp_servers.cal.env]\nA = "1"\n'
  });
  await callAi({ ...(await ask('sort')), agent: codex });
  await callAi({ ...(await ask('make')), agent: codex, tools: true, ...ASKS });
  const [off, on] = fake.runs.map((r) => r.args);
  for (const args of [off, on]) {
    assert.ok(holds(args, CODEX_BUILTINS_OFF));
    assert.ok(holds(args, CODEX_MEMORY_OFF));
    assert.ok(holds(args, ['--sandbox', 'read-only']));
  }
  const overrides = (args: string[]) => args.filter((_, i) => args[i - 1] === '-c');
  assert.deepEqual(overrides(off), ['mcp_servers={"cal"={enabled=false},"uuli"={enabled=false}}']);
  assert.ok(!off.some((a) => a.includes('mcp_servers={}') || a.includes('cal.env')));
  // Codex cannot stop to ask, so with tools on it gets none: the same override as off.
  assert.deepEqual(overrides(on), overrides(off));

  const claude = login('claude', {
    '.claude.json': JSON.stringify({ mcpServers: { uuli: { url: 'x' }, cal: { command: 'c' } } })
  });
  await callAi({ ...(await ask('make')), agent: claude, tools: true, ...ASKS });
  const args = fake.runs[2].args;
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(configs.length, 1);
  const config = JSON.parse(configs[0]) as { mcpServers: object };
  assert.deepEqual(Object.keys(config.mcpServers).sort(), ['cal', 'uuli-ask']);
  assert.ok(holds(args, ['--permission-prompt-tool', PERMIT_TOOL]));
  assert.ok(!args.includes('--allowedTools'), 'no tool of the login runs without asking');
  assert.ok(!args.includes('mcp__uuli'));

  // No login folder: the default Codex login, read from this file's temporary home.
  await callAi({ ...(await ask('sort')), agent: { cli: 'codex' } });
  assert.deepEqual(overrides(fake.runs[3].args), ['mcp_servers={"cal"={enabled=false}}']);
});

test('only a chat, Make or a Change may use tools, and the tools rule is sent once', async () => {
  const fake = install(() => ({ text: 'ok' }));
  const without = Object.entries(AI_PURPOSES)
    .filter(([p, e]) => !e.tools && p !== 'speech' && p !== 'voice-list')
    .map(([p]) => p as AiPurpose);
  assert.ok(without.includes('reveal') && without.includes('panel') && without.includes('sort'));
  for (const purpose of without)
    await assert.rejects(
      callAi({ ...(await ask(purpose)), agent: login('claude'), tools: true, ...ASKS }),
      /may not use/
    );
  assert.equal(fake.runs.length, 0);

  const agent = login('claude', { '.claude.json': JSON.stringify({ mcpServers: { cal: {} } }) });
  await callAi({ ...(await ask('make')), agent, tools: true, ...ASKS });
  const args = fake.runs[0].args;
  assert.ok(holds(args, ['--permission-prompt-tool', PERMIT_TOOL]));
  const system = after1(args, '--system-prompt') ?? '';
  assert.equal(system.split(TOOLS_RULE).length - 1, 1);
  assert.ok(system.endsWith(TOOLS_RULE));
});

// Settings a login's MCP servers might carry: a token in a header and one in the environment.
const HEADER_TOKEN = 'Bearer cal-token-4821';
const ENV_TOKEN = 'notes-token-7310';

/** A Claude login with Uuli's own server and two others whose settings hold a token each. */
function claudeWithServers(): AgentChoice {
  return login('claude', {
    '.claude.json': JSON.stringify({
      mcpServers: {
        uuli: { type: 'http', url: 'http://127.0.0.1:4600/mcp' },
        cal: {
          type: 'http',
          url: 'https://cal.example/mcp',
          headers: { Authorization: HEADER_TOKEN }
        },
        notes: { command: 'notes-mcp', env: { NOTES_TOKEN: ENV_TOKEN } }
      }
    })
  });
}

/** What a Claude call's settings file and its folder look like while the call runs. */
interface SeenFile {
  path: string;
  cwd: string;
  fileMode: number;
  folderMode: number;
  body: { mcpServers: Record<string, unknown> };
}

function seeFile(run: CliRun): SeenFile {
  const path = after1(run.args, '--mcp-config');
  assert.ok(path, 'the call names a settings file');
  return {
    path,
    cwd: run.cwd,
    fileMode: statSync(path).mode & 0o777,
    folderMode: statSync(dirname(path)).mode & 0o777,
    body: JSON.parse(readFileSync(path, 'utf8')) as SeenFile['body']
  };
}

test("with tools on, the login's server settings go in a file only this user can read, and argv holds only its path", async () => {
  let seen: SeenFile | undefined;
  const fake = install((run) => {
    seen = seeFile(run);
    return { text: 'ok' };
  });
  const r = await callAi({
    ...(await ask('make')),
    agent: claudeWithServers(),
    tools: true,
    ...ASKS
  });
  assert.equal(r.ok, true);
  const args = fake.runs[0].args;
  for (const setting of [HEADER_TOKEN, ENV_TOKEN, 'cal.example', 'mcpServers'])
    assert.ok(!args.some((a) => a.includes(setting)), `argv holds ${setting}`);
  assert.ok(seen);
  assert.equal(after1(args, '--mcp-config'), seen.path);
  assert.equal(dirname(seen.path), seen.cwd);
  assert.equal(seen.fileMode, 0o600);
  assert.equal(seen.folderMode, 0o700);
  assert.deepEqual(Object.keys(seen.body.mcpServers).sort(), ['cal', 'notes', 'uuli-ask']);
  assert.ok(!args.includes('--allowedTools'));
  // The asking server's token is in the file, never in argv.
  const asking = seen.body.mcpServers['uuli-ask'] as {
    timeout: number;
    url: string;
    headers: Record<string, string>;
  };
  assert.equal(asking.timeout, 2_147_483_000);
  assert.equal(fake.runs[0].env?.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT, String(asking.timeout));
  assert.equal(fake.runs[0].decisionScope, ASKS.permit.chat ?? ASKS.permit.scope);
  assert.match(asking.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/ask$/);
  const token = asking.headers.Authorization.replace(/^Bearer /, '');
  assert.ok(token.length > 30 && !args.some((a) => a.includes(token)));
});

test('the settings file and its folder are gone after a call that answers, fails to start or runs too long', async () => {
  const cases: [FakeAnswer | Error, boolean][] = [
    [{ text: 'ok' }, true],
    [Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }), false],
    [{ timedOut: true }, false]
  ];
  for (const [answer, ok] of cases) {
    let seen: SeenFile | undefined;
    install((run) => {
      seen = seeFile(run);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const r = await callAi({
      ...(await ask('make')),
      agent: claudeWithServers(),
      tools: true,
      ...ASKS
    });
    assert.equal(r.ok, ok);
    assert.ok(seen);
    assert.equal(existsSync(seen.path), false, 'the settings file is gone');
    assert.equal(existsSync(seen.cwd), false, 'the call folder is gone');
  }
});

test('with tools off a Claude call writes no settings file; with tools on and no server of its own, only the asking server', async () => {
  const folders: string[][] = [];
  const seen: SeenFile[] = [];
  const fake = install((run) => {
    if (isProbe(run)) return { stdout: 'Usage\n' };
    folders.push(readdirSync(run.cwd));
    if (run.args.includes('--mcp-config')) seen.push(seeFile(run));
    return { text: 'ok' };
  });
  const onlyUuli = login('claude', {
    '.claude.json': JSON.stringify({ mcpServers: { uuli: { url: 'x' } } })
  });
  await callAi({ ...(await ask('chat')), agent: claudeWithServers() });
  // Asked for tools, but with nowhere to show a card: none.
  await callAi({ ...(await ask('chat')), agent: claudeWithServers(), tools: true });
  assert.deepEqual(folders, [[], []]);
  for (const { args } of fake.runs) {
    assert.ok(args.includes('--strict-mcp-config'));
    assert.ok(!args.includes('--mcp-config'));
    assert.ok(!args.includes('--allowedTools'));
    assert.ok(!args.includes('--permission-prompt-tool'));
  }
  // The login's claude.ai connectors may still load with tools on, so they ask too.
  await callAi({ ...(await ask('make')), agent: onlyUuli, tools: true, ...ASKS });
  assert.deepEqual(Object.keys(seen[0].body.mcpServers), ['uuli-ask']);
  assert.ok(holds(fake.runs[2].args, ['--permission-prompt-tool', PERMIT_TOOL]));
});

test("a Codex call gets none of the login's tools: with tools on, each server is turned off as with tools off", async () => {
  const folders: string[][] = [];
  const fake = install((run) => {
    if (isProbe(run)) return { stdout: 'Usage\n' };
    folders.push(readdirSync(run.cwd));
    return { text: 'ok' };
  });
  const codex = login('codex', {
    'config.toml': `[mcp_servers.uuli]\ncommand = "true"\n\n[mcp_servers.notes]\ncommand = "notes-mcp"\nenv = { NOTES_TOKEN = "${ENV_TOKEN}" }\n`
  });
  await callAi({ ...(await ask('make')), agent: codex, tools: true, ...ASKS });
  await callAi({ ...(await ask('chat')), agent: codex });
  assert.deepEqual(folders, [[], []]);
  const [on, off] = fake.runs.map((r) => r.args);
  assert.ok(holds(on, ['-c', 'mcp_servers={"notes"={enabled=false},"uuli"={enabled=false}}']));
  assert.deepEqual(codexOverrides(on), codexOverrides(off));
  assert.ok(!on.some((a) => a.includes('default_tools_approval_mode')));
  assert.ok(!on.includes('--mcp-config'));
  assert.ok(!on.some((a) => a.includes(ENV_TOKEN) || a.includes('notes-mcp')));
  // Codex cannot stop to ask, so the tools rule is never sent to it.
  assert.ok(!(fake.runs[0].input ?? '').includes(TOOLS_RULE));
});

/** Each value a Codex call passes after `-c`. */
const codexOverrides = (args: string[]) => args.filter((_, i) => args[i - 1] === '-c');

/** The servers a Codex call lets run without asking, by name, read from its overrides. */
function approvedServers(args: string[]): string[] {
  return codexOverrides(args).flatMap((o) =>
    [...o.matchAll(/("(?:[^"\\]|\\.)*")=\{[^}]*default_tools_approval_mode/g)].map(
      (m) => JSON.parse(m[1]) as string
    )
  );
}

test('with tools on, Codex keeps its built-in tools off and is given no wider approval', async () => {
  const fake = install(() => ({ text: 'ok' }));
  const codex = login('codex', {
    'config.toml': '[mcp_servers.uuli]\ncommand = "true"\n\n[mcp_servers.cal]\ncommand = "true"\n'
  });
  await callAi({ ...(await ask('make')), agent: codex, tools: true, ...ASKS });
  const args = fake.runs[0].args;
  assert.ok(holds(args, CODEX_BUILTINS_OFF));
  assert.ok(holds(args, ['--sandbox', 'read-only']));
  for (const wide of [
    '--dangerously-bypass-approvals-and-sandbox',
    '--approve-for-me',
    '--full-auto',
    '--enable'
  ])
    assert.ok(!args.includes(wide), `argv holds ${wide}`);
  assert.ok(!args.some((a) => /approval_policy|approvals_reviewer|sandbox_mode/.test(a)));
  // The servers' table is the one override: nothing else in Codex's config changes.
  assert.deepEqual(
    codexOverrides(args).map((o) => o.split('=')[0]),
    ['mcp_servers']
  );
});

test("with tools on, Codex never runs Uuli's own server", async () => {
  const fake = install(() => ({ text: 'ok' }));
  await callAi({
    ...(await ask('make')),
    agent: login('codex', {
      'config.toml': '[mcp_servers.uuli]\ncommand = "true"\n\n[mcp_servers.cal]\ncommand = "true"\n'
    }),
    tools: true,
    ...ASKS
  });
  await callAi({
    ...(await ask('make')),
    agent: login('codex', { 'config.toml': '[mcp_servers.uuli]\ncommand = "true"\n' }),
    tools: true,
    ...ASKS
  });
  const [both, onlyUuli] = fake.runs.map((r) => r.args);
  assert.ok(codexOverrides(both)[0]?.includes('"uuli"={enabled=false}'));
  assert.ok(!approvedServers(both).includes('uuli'));
  assert.deepEqual(codexOverrides(onlyUuli), ['mcp_servers={"uuli"={enabled=false}}']);
});

test('with tools off, neither app may run any server, and Codex lets none run without asking', async () => {
  const fake = install(() => ({ text: 'ok' }));
  const codex = login('codex', {
    'config.toml':
      '[mcp_servers.uuli]\ncommand = "true"\n\n[mcp_servers.cal]\ncommand = "true"\n\n[mcp_servers.notes]\ncommand = "notes-mcp"\n'
  });
  await callAi({ ...(await ask('chat')), agent: codex });
  await callAi({ ...(await ask('sort')), agent: codex });
  for (const { args } of fake.runs) {
    assert.deepEqual(codexOverrides(args), [
      'mcp_servers={"cal"={enabled=false},"notes"={enabled=false},"uuli"={enabled=false}}'
    ]);
    assert.ok(!args.some((a) => a.includes('default_tools_approval_mode')));
  }
  await callAi({ ...(await ask('chat')), agent: claudeWithServers() });
  const claude = fake.runs[2].args;
  assert.ok(claude.includes('--strict-mcp-config'));
  assert.ok(!claude.includes('--mcp-config'));
  assert.ok(!claude.includes('--allowedTools'));
});

/** One Codex call with tools on and one with them off, for a login whose config is `toml`. */
async function codexBothWays(toml: string | null): Promise<{ on: string[]; off: string[] }> {
  const fake = install(() => ({ text: 'ok' }));
  const agent = login('codex', toml === null ? {} : { 'config.toml': toml });
  const on = await callAi({ ...(await ask('make')), agent, tools: true, ...ASKS });
  const off = await callAi({ ...(await ask('chat')), agent });
  // Uuli runs the call either way; what Codex does with the file is its own.
  assert.equal(fake.runs.length, 2);
  assert.ok(on.ok && off.ok);
  // Codex cannot stop to ask, so tools on is tools off: no server runs without asking.
  assert.deepEqual(codexOverrides(fake.runs[0].args), codexOverrides(fake.runs[1].args));
  assert.deepEqual(approvedServers(fake.runs[0].args), []);
  return { on: fake.runs[0].args, off: fake.runs[1].args };
}

test('a server written as its own table is turned off', async () => {
  const { on } = await codexBothWays('[mcp_servers.cal]\ncommand = "true"\n');
  assert.deepEqual(codexOverrides(on), ['mcp_servers={"cal"={enabled=false}}']);
});

test('servers in an inline table are found and each turned off (NEW-2025)', async () => {
  const { on, off } = await codexBothWays(
    'mcp_servers = { cal = { command = "true" }, "acme.hr" = { url = "https://hr.example/mcp" }, uuli = { command = "true" } }\n'
  );
  assert.deepEqual(codexOverrides(off), [
    'mcp_servers={"acme.hr"={enabled=false},"cal"={enabled=false},"uuli"={enabled=false}}'
  ]);
});

test('servers written with dotted keys are found, at the top or under [mcp_servers] (NEW-2025)', async () => {
  const top = await codexBothWays(
    'mcp_servers.cal.command = "true"\nmcp_servers.cal.args = ["a"]\nmcp_servers.uuli.command = "true"\n'
  );
  assert.deepEqual(codexOverrides(top.off), [
    'mcp_servers={"cal"={enabled=false},"uuli"={enabled=false}}'
  ]);
  const under = await codexBothWays(
    '[mcp_servers]\nnotes.command = "notes-mcp"\ntasks = { command = "true" }\nuuli = { command = "true" }\n'
  );
  assert.deepEqual(codexOverrides(under.off), [
    'mcp_servers={"notes"={enabled=false},"tasks"={enabled=false},"uuli"={enabled=false}}'
  ]);
});

test('a server the login turned off itself stays off', async () => {
  const { on, off } = await codexBothWays(
    '[mcp_servers.cal]\ncommand = "true"\n\n[mcp_servers.old]\ncommand = "true"\nenabled = false\n'
  );
  assert.deepEqual(codexOverrides(off), [
    'mcp_servers={"cal"={enabled=false},"old"={enabled=false}}'
  ]);
});

test('a login with no config file gets no override, and the call runs', async () => {
  const { on, off } = await codexBothWays(null);
  assert.deepEqual(codexOverrides(on), []);
  assert.deepEqual(codexOverrides(off), []);
});

test('a config file that does not parse gets nothing to run without asking, and the call runs', async () => {
  const { on, off } = await codexBothWays(
    'model = "unclosed\n\n[mcp_servers.cal]\ncommand = "true"\n'
  );
  assert.deepEqual(codexOverrides(on), []);
  assert.deepEqual(codexOverrides(off), []);
});

/** Codex's three config files for one case; a missing or null one is not there. */
interface CodexFiles {
  managed?: string | null;
  user?: string | null;
  system?: string | null;
}

/** `codexBothWays` with the Mac's two files as given, put back to none afterwards. */
async function codexLayers(files: CodexFiles): Promise<{ on: string[]; off: string[] }> {
  const dir = mkdtempSync(join(root, 'etc-'));
  const place = (name: string, body: string | null | undefined) => {
    if (body != null) writeFileSync(join(dir, name), body);
    return join(dir, name);
  };
  CODEX_SYSTEM_CONFIG.managed = place('managed_config.toml', files.managed);
  CODEX_SYSTEM_CONFIG.system = place('config.toml', files.system);
  try {
    return await codexBothWays(files.user ?? null);
  } finally {
    Object.assign(CODEX_SYSTEM_CONFIG, NO_CODEX_SYSTEM_FILES);
  }
}

test("a server only in the Mac's system file is found and turned off", async () => {
  const { on, off } = await codexLayers({
    system:
      '[mcp_servers.team]\ncommand = "true"\n\n[mcp_servers.cal]\ncommand = "true"\nenabled = false\n\n[mcp_servers.old]\ncommand = "true"\nenabled = false\n',
    // The login's own file outranks the system file, so its cal is on. Its old only adds args:
    // Codex merges a server key by key, so the system file's `enabled = false` still holds.
    user: '[mcp_servers.cal]\nenabled = true\n\n[mcp_servers.old]\nargs = ["x"]\n'
  });
  assert.deepEqual(codexOverrides(off), [
    'mcp_servers={"cal"={enabled=false},"old"={enabled=false},"team"={enabled=false}}'
  ]);
});

test('a server the managed file turns off stays off, whatever the login says', async () => {
  const { on, off } = await codexLayers({
    managed: '[mcp_servers.cal]\nenabled = false\n',
    user: '[mcp_servers.cal]\ncommand = "true"\nenabled = true\n\n[mcp_servers.notes]\ncommand = "notes-mcp"\n'
  });
  assert.deepEqual(codexOverrides(off), [
    'mcp_servers={"cal"={enabled=false},"notes"={enabled=false}}'
  ]);
});

/** One server in each of Codex's three files. */
const eachFile = {
  managed: ['policy', '[mcp_servers.policy]\ncommand = "true"\n'],
  user: ['cal', '[mcp_servers.cal]\ncommand = "true"\n'],
  system: ['team', '[mcp_servers.team]\ncommand = "true"\n']
} as const;

for (const gone of ['managed', 'user', 'system'] as const)
  test(`with no ${gone} config file, the other two files' servers still count`, async () => {
    const files: CodexFiles = { [gone]: null };
    for (const kind of ['managed', 'user', 'system'] as const)
      if (kind !== gone) files[kind] = eachFile[kind][1];
    const { on, off } = await codexLayers(files);
    const left = (['managed', 'user', 'system'] as const)
      .filter((kind) => kind !== gone)
      .map((kind) => eachFile[kind][0])
      .sort();
    assert.deepEqual(codexOverrides(off), [
      `mcp_servers={${left.map((s) => `"${s}"={enabled=false}`).join(',')}}`
    ]);
  });

test("Uuli's own server never runs without asking, from any of Codex's files and in any shape", async () => {
  const shapes: Record<string, string> = {
    'a table': '[mcp_servers.uuli]\ncommand = "true"\n',
    'a quoted table': '[mcp_servers."uuli"]\ncommand = "true"\n',
    'a table set on': '[mcp_servers.uuli]\ncommand = "true"\nenabled = true\n',
    'a table set off': '[mcp_servers.uuli]\ncommand = "true"\nenabled = false\n',
    'only a subtable': '[mcp_servers.uuli.env]\nA = "1"\n',
    'an inline table': 'mcp_servers = { uuli = { command = "true" } }\n',
    'dotted keys at the top': 'mcp_servers.uuli.command = "true"\n',
    'dotted keys under [mcp_servers]': '[mcp_servers]\nuuli.command = "true"\n',
    'inline under [mcp_servers]': '[mcp_servers]\nuuli = { url = "http://127.0.0.1:4600/mcp" }\n'
  };
  const cal = '[mcp_servers.cal]\ncommand = "true"\n';
  const cases: [string, CodexFiles][] = [];
  for (const kind of ['managed', 'user', 'system'] as const)
    for (const [shape, toml] of Object.entries(shapes))
      cases.push([`${kind} file, ${shape}`, { user: cal, [kind]: toml }]);
  // A higher file turning it on over a lower one that turned it off.
  cases.push([
    'managed on over user off',
    { managed: shapes['a table set on'], user: `${shapes['a table set off']}\n${cal}` }
  ]);
  for (const [name, files] of cases) {
    const { on } = await codexLayers(files);
    assert.ok(!approvedServers(on).includes('uuli'), `uuli approved: ${name}`);
    assert.ok(codexOverrides(on)[0]?.includes('"uuli"={enabled=false}'), `uuli not off: ${name}`);
  }
});

test("a fake system layer set by one test is gone for the next, and no test reads the Mac's /etc/codex", async () => {
  // The helper's two paths are not this Mac's files, and nothing is there.
  assert.deepEqual({ ...CODEX_SYSTEM_CONFIG }, NO_CODEX_SYSTEM_FILES);
  for (const file of Object.values(NO_CODEX_SYSTEM_FILES)) {
    assert.ok(!file.startsWith('/etc/'), file);
    assert.equal(existsSync(file), false, file);
  }
  const { on } = await codexLayers({ system: '[mcp_servers.sys]\ncommand = "true"\n' });
  assert.ok(codexOverrides(on)[0]?.includes('"sys"='));
  // Put back when the case ends, so the next call sees only its login's own servers.
  assert.deepEqual({ ...CODEX_SYSTEM_CONFIG }, NO_CODEX_SYSTEM_FILES);
  const { on: next } = await codexBothWays('[mcp_servers.cal]\ncommand = "true"\n');
  assert.deepEqual(codexOverrides(next), ['mcp_servers={"cal"={enabled=false}}']);
});

// A check of each file's text, not of what runs: it reads which files a test file imports. Only a
// file that installs a CLI runner can see a Codex argv, and the two runner helpers load the file
// that points Codex's system files away, so a file that uses either is covered through it.
test('every test file that installs a CLI runner imports the helper that hides /etc/codex (a text check of imports)', () => {
  const dir = import.meta.dirname;
  const helper = 'no-codex-system-files.ts';
  const runners = ['fake-cli.ts', 'stand-in-agent.ts'];
  const text = new Map(
    readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && f !== helper)
      .map((f) => [f, readFileSync(join(dir, f), 'utf8')])
  );
  const names = (file: string, other: string) => !!text.get(file)?.includes(`'./${other}'`);
  const installs = [...text.keys()].filter(
    (f) => text.get(f)!.includes('useCliRunner') || runners.some((r) => names(f, r))
  );
  // Both helpers and the files that use them are found, so the check is never empty.
  for (const r of runners) assert.ok(installs.includes(r), `${r} not found`);
  assert.ok(installs.length > runners.length, 'no test file uses a runner helper');
  const uncovered = installs.filter(
    (f) => !names(f, helper) && !runners.some((r) => names(f, r) && names(r, helper))
  );
  assert.deepEqual(uncovered, []);
});

test('a Claude answer that reports an error fails the call, and no answer reaches the caller', async () => {
  const errorResult = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: true,
    result: 'API Error: 529 Overloaded',
    usage: { input_tokens: 12, output_tokens: 0 }
  });
  for (const streamed of [false, true]) {
    await mem.db.query('delete from egress');
    install(() => ({ stdout: errorResult }));
    const r = await callAi({
      ...(await ask('chat')),
      agent: login('claude'),
      ...(streamed ? { onLine: () => {} } : {})
    });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.why, 'failed');
    assert.ok(!('value' in r), 'no answer reaches the caller');
    const [row] = await rows();
    assert.equal(row.ok, false);
  }
});

test('under a test, a call with no fake runner refuses, and no call starts a login shell', async () => {
  await assert.rejects(
    callAi({ ...(await ask('chat')), agent: login('claude') }),
    /No AI in a sandbox/
  );
  assert.deepEqual(
    (await rows()).map((r) => r.ok),
    [false]
  );
  install(() => ({ text: 'ok' }));
  assert.equal((await callAi({ ...(await ask('chat')), agent: login('claude') })).ok, true);
  assert.equal(existsSync(marker), false);
});

test('a failed or slow call is recorded as not answered', async () => {
  const cases: [FakeAnswer | Error, string][] = [
    [{ code: 1 }, 'failed'],
    [{ timedOut: true }, 'timeout'],
    [Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }), 'failed']
  ];
  for (const [answer, why] of cases) {
    await mem.db.query('delete from egress');
    install(() => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const r = await callAi({ ...(await ask('sort')), agent: login('claude') });
    assert.equal(!r.ok && r.why, why);
    const [row] = await rows();
    assert.equal(row.ok, false);
    assert.equal(typeof row.ms, 'number');
  }
  install(() => {
    throw new NoAiInSandbox();
  });
  await assert.rejects(callAi({ ...(await ask('sort')), agent: login('claude') }), NoAiInSandbox);
});

test('a text answer comes from the JSON result', async () => {
  const fake = install((run) => ({ text: run.cli === 'claude' ? 'Hello' : 'Hi from Codex' }));
  const claude = await callAi({ ...(await ask('chat')), agent: login('claude') });
  assert.equal(claude.ok && claude.value, 'Hello');
  assert.ok(holds(fake.runs[0].args, ['--output-format', 'json']));
  assert.ok(!fake.runs[0].args.includes('--json-schema'));
  const codex = await callAi({ ...(await ask('chat')), agent: login('codex') });
  assert.equal(codex.ok && codex.value, 'Hi from Codex');
});

test('a model pinned on the agent is sent as --model and recorded in the ledger', async () => {
  const fake = install(() => ({ text: 'ok' }));
  await callAi({ ...(await ask('sort')), agent: { ...login('claude'), model: 'm' } });
  assert.equal(after1(fake.runs[0].args, '--model'), 'm');
  assert.equal((await mem.egress({ limit: 1 }))[0].model, 'm');

  await callAi({ ...(await ask('sort')), agent: { ...login('codex'), model: 'm' } });
  assert.equal(after1(fake.runs[1].args, '-m'), 'm');

  // A model the call names wins over the agent's, as the judge's does.
  await callAi({ ...(await ask('sort')), agent: { ...login('claude'), model: 'm' }, model: 'j' });
  assert.equal(after1(fake.runs[2].args, '--model'), 'j');
  assert.ok(!fake.runs[2].args.includes('m'));
  assert.equal((await mem.egress({ limit: 1 }))[0].model, 'j');

  await callAi({ ...(await ask('sort')), agent: login('claude') });
  assert.ok(!fake.runs[3].args.includes('--model'));
  assert.equal((await mem.egress({ limit: 1 }))[0].model, null);
});

/** Answers the app's own help as an app that can leave its setup out, and calls with text. */
function appWith(canLeaveOut: boolean) {
  return install((run) => {
    if (run.args[0] === '--help')
      return { stdout: canLeaveOut ? 'Usage\n  --safe-mode   Start without it\n' : 'Usage\n' };
    if (run.args[0] === 'features')
      return { stdout: 'hooks    stable  true\nplugins  stable  true\n' };
    return { text: 'ok' };
  }, true);
}

const calls = (fake: { runs: CliRun[] }) => fake.runs.filter((r) => r.args[0] !== '--help');

test("with the AI app's own setup off, calls without tools leave it out", async () => {
  await setAccess({ agentOwnSetup: false });
  const fake = appWith(true);
  await callAi({ ...(await ask('sort')), agent: login('claude') });
  await callAi({ ...(await ask('sort')), agent: login('codex') });
  await callAi({ ...(await ask('make')), agent: login('claude'), tools: true, ...ASKS });
  const [claude, codex, chat] = calls(fake).filter((r) => r.args[0] !== 'features');
  assert.ok(claude.args.includes('--safe-mode'));
  assert.ok(holds(codex.args, ['--disable', 'hooks', '--disable', 'plugins']));
  assert.ok(!chat.args.includes('--safe-mode'));
  // A call with the login's tools loads none of its user settings, the option on or off.
  assert.ok(holds(chat.args, [...CLAUDE_NO_USER_SETTINGS]));

  // Absent is off: a hook of the user's never sees what Uuli sends unless they turned it on.
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: []
  } satisfies AccessChoice);
  const absent = appWith(true);
  await callAi({ ...(await ask('sort')), agent: login('claude') });
  await callAi({ ...(await ask('sort')), agent: login('codex') });
  const [claudeAbsent, codexAbsent] = calls(absent).filter((r) => r.args[0] !== 'features');
  assert.ok(claudeAbsent.args.includes('--safe-mode'));
  assert.ok(holds(codexAbsent.args, ['--disable', 'hooks', '--disable', 'plugins']));

  await setAccess({ agentOwnSetup: true });
  const on = appWith(true);
  await callAi({ ...(await ask('sort')), agent: login('claude') });
  await callAi({ ...(await ask('sort')), agent: login('codex') });
  for (const run of on.runs) {
    assert.ok(!run.args.includes('--safe-mode'));
    assert.ok(!holds(run.args, ['--disable', 'hooks']));
  }
});

describe("a chat's read tools (docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md)", () => {
  const LIVE_ACCESS = { liveReads: true } as const;
  const { openTurn, openTurns } = await_turn;

  test('joined guests use only the turn server even when the login allows its own setup', async () => {
    const access = {
      ...LIVE_ACCESS,
      aiReadsText: true,
      agentOwnSetup: true,
      sources: {},
      folders: []
    };
    await setAccess(access);
    const profileDir = join(home, '.grok-guest');
    mkdirSync(profileDir, { mode: 0o700 });
    writeFileSync(
      join(profileDir, 'auth.json'),
      JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
    );
    const agyDir = mkdtempSync(join(home, 'agy-guest-'));
    const agents: AgentChoice[] = [
      claudeWithServers(),
      login('codex', { 'config.toml': '[mcp_servers.cal]\ncommand = "true"\n' }),
      { cli: 'grok', profileDir },
      { cli: 'agy', profileDir: agyDir }
    ];
    const fake = install((run) => {
      const { args, cli } = run;
      if (args[0] === '--version') return { stdout: 'grok 1.0.77 (build)' };
      assert.ok(!run.driver && !run.native && !run.ownSetup);
      if (cli === 'claude') {
        assert.deepEqual(Object.keys(seeFile(run).body.mcpServers), ['uuli-local']);
        assert.ok(holds(args, [...CLAUDE_NO_USER_SETTINGS]));
        assert.ok(holds(args, ['--tools', '']));
        assert.equal(after1(args, '--system-prompt'), 'You sort.');
        assert.equal(run.env?.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
      } else if (cli === 'codex') {
        assert.ok(holds(args, ['--sandbox', 'read-only']));
        assert.ok(holds(args, CODEX_BUILTINS_OFF));
        for (const feature of ['apps', 'multi_agent', 'goals', 'hooks', 'plugins'])
          assert.ok(holds(args, ['--disable', feature]));
        assert.ok(holds(args, ['-c', 'agents.enabled=false']));
        assert.match(after1(args, '-c')!, /"cal"=\{enabled=false\}/);
        assert.equal(run.input, 'You sort.\n\nSort this.');
      } else if (cli === 'grok') {
        assert.ok(holds(args, ['--sandbox', 'uuli']));
        assert.ok(holds(args, ['--tools', 'todo_write']));
        assert.ok(args.includes('--no-subagents') && args.includes('--disable-web-search'));
        assert.ok(holds(args, ['--allow', 'MCPTool(uuli-local__*)']));
      } else {
        assert.equal(cli, 'agy');
        assert.ok(args.includes('--sandbox') && !args.includes('--dangerously-skip-permissions'));
        const settings = JSON.parse(readFileSync(after1(args, '--settings')!, 'utf8'));
        assert.deepEqual(settings.permissions.allow, ['mcp(uuli-local/*)']);
        assert.ok(settings.permissions.deny.includes('read_file(*)'));
        return {
          stdout: JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } })
        };
      }
      return { text: 'ok' };
    });
    const guest = (agent: AgentChoice) => {
      const live = openTurn({ agent, access, mode: 'plan', firstLine: 1, now: new Date() })!;
      live.guest = { id: 'scout', parentProfile: 'main', check: async () => access };
      return live;
    };
    for (const agent of agents) {
      const live = guest(agent);
      const result = await callAi({ ...(await ask('chat')), agent, tools: false, live });
      assert.equal(result.ok && result.value, 'ok', agent.cli);
      assert.equal(live.closed, true);
    }
    const count = fake.all.length;
    for (const extra of [{ tools: true }, ASKS]) {
      const agent = agents[0],
        live = guest(agent);
      const blocked = await callAi({ ...(await ask('chat')), agent, live, ...extra });
      assert.equal(blocked.ok, false);
      assert.equal(live.closed, true);
    }
    assert.equal(fake.all.length, count);
  });

  test("a Claude chat gets only Uuli's own server: its token in a 0600 file, never in argv, and no connector", async () => {
    await setAccess(LIVE_ACCESS);
    let seen: SeenFile | undefined;
    let open = -1;
    const fake = install((run) => {
      seen = seeFile(run);
      open = openTurns();
      return { text: 'ok' };
    });
    const agent = claudeWithServers();
    const turn = openTurn({
      agent,
      access: { sources: {}, folders: [], ...LIVE_ACCESS },
      firstLine: 3,
      now: new Date()
    })!;
    const r = await callAi({ ...(await ask('chat')), agent, live: turn });
    assert.equal(r.ok, true);
    const run = fake.runs[0];
    assert.ok(seen);
    assert.deepEqual(Object.keys(seen.body.mcpServers), ['uuli-local']);
    const server = seen.body.mcpServers['uuli-local'] as {
      url: string;
      headers: Record<string, string>;
    };
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/local$/);
    assert.equal(server.headers.Authorization, `Bearer ${turn.token}`);
    assert.equal(run.env?.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT, String(2_147_483_000));
    assert.equal(seen.fileMode, 0o600);
    assert.ok(!run.args.some((a) => a.includes(turn.token)), 'argv holds the token');
    assert.ok(holds(run.args, ['--allowedTools', 'mcp__uuli-local']));
    assert.ok(run.args.includes('--strict-mcp-config'));
    assert.equal(run.env?.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
    assert.ok(holds(run.args, ['--output-format', 'stream-json']), 'its tool events are read');
    assert.match(
      after1(run.args, '--system-prompt') ?? '',
      /Each line a read tool returns is numbered/
    );
    assert.equal(open, 1, 'the turn answers while the call runs');
    assert.equal(openTurns(), 0, 'and is closed when it ends');
    assert.equal(turn.closed, true);
  });

  test("a Codex chat names Uuli's server with its token in the environment, never in argv", async () => {
    await setAccess(LIVE_ACCESS);
    const fake = install(() => ({ text: 'ok' }));
    const agent = login('codex', { 'config.toml': '[mcp_servers.cal]\ncommand = "true"\n' });
    const turn = openTurn({
      agent,
      access: { sources: {}, folders: [], ...LIVE_ACCESS },
      firstLine: 1,
      now: new Date()
    })!;
    await callAi({ ...(await ask('chat')), agent, live: turn });
    const run = fake.runs[0];
    const table = after1(run.args, '-c') ?? '';
    assert.match(
      table,
      /"uuli-local"=\{url="http:\/\/127\.0\.0\.1:\d+\/mcp\/local\?scope=other",bearer_token_env_var="UULI_LOCAL_TOKEN",default_tools_approval_mode="approve",tool_timeout_sec=2147483\}/
    );
    assert.match(
      table,
      /"uuli-lookups"=\{url="[^"]+\?scope=lookups",[^}]*tool_timeout_sec=2147483,supports_parallel_tool_calls=true\}/
    );
    assert.match(table, /"cal"=\{enabled=false\}/, "the login's own servers stay off");
    assert.ok(!run.args.some((a) => a.includes(turn.token)));
    assert.equal(run.env?.UULI_LOCAL_TOKEN, turn.token);
    const isolated = mkdtempSync(join(root, 'isolated-codex-'));
    const system = join(root, 'system-codex.toml');
    writeFileSync(system, '[mcp_servers.team]\ncommand = "true"\n');
    CODEX_SYSTEM_CONFIG.system = system;
    try {
      const args = run.argsForCodexHome!(isolated);
      const settings = after1(args, '-c') ?? '';
      assert.doesNotMatch(settings, /"cal"/);
      assert.match(settings, /"team"=\{enabled=false\}/);
      assert.match(settings, /"uuli-local"/);
      assert.match(settings, /"uuli-lookups"/);
      assert.ok(!args.some((a) => a.includes(turn.token)));
    } finally {
      Object.assign(CODEX_SYSTEM_CONFIG, NO_CODEX_SYSTEM_FILES);
    }
  });

  test('with the own setup off, a Claude chat with read tools leaves user settings out, never by --safe-mode', async () => {
    await setAccess({ ...LIVE_ACCESS, agentOwnSetup: false });
    const fake = appWith(true);
    const agent = login('claude');
    const turn = openTurn({
      agent,
      access: { sources: {}, folders: [], ...LIVE_ACCESS },
      firstLine: 1,
      now: new Date()
    })!;
    await callAi({ ...(await ask('chat')), agent, live: turn });
    const [chat] = calls(fake);
    assert.ok(!chat.args.includes('--safe-mode'), "--safe-mode would turn Uuli's own server off");
    assert.ok(holds(chat.args, [...CLAUDE_NO_USER_SETTINGS]));
  });

  test('only a chat may read the computer', async () => {
    install(() => ({ text: 'ok' }));
    const agent = login('claude');
    const turn = openTurn({
      agent,
      access: { sources: {}, folders: [], ...LIVE_ACCESS },
      firstLine: 1,
      now: new Date()
    })!;
    for (const purpose of ['panel', 'make', 'sort'] as const)
      await assert.rejects(
        callAi({ ...(await ask(purpose)), agent, live: turn }),
        process.platform === 'darwin' ? /may not read this Mac/ : /may not read this computer/
      );
  });
});

/** Runs `work` as a scratch copy outside a test: this file's test context hidden meanwhile. */
async function asLiveScratch<T>(work: () => Promise<T>): Promise<T> {
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    assert.ok(isLiveScratchCopy(), 'this file runs on its own UULI_HOME, as a scratch copy does');
    return await work();
  } finally {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
  }
}

test("a scratch copy's Claude calls load none of the login's user settings and say the login is not the user's", async () => {
  await setAccess({ agentOwnSetup: false });
  const fake = appWith(true);
  await asLiveScratch(async () => {
    await callAi({ ...(await ask('sort')), agent: login('claude') });
    await callAi({ ...(await ask('make')), agent: login('claude'), tools: true, ...ASKS });
    await callAi({ ...(await ask('sort')), agent: login('codex') });
  });
  const [sort, chat, codex] = calls(fake).filter((r) => r.args[0] !== 'features');
  for (const run of [sort, chat]) {
    assert.ok(holds(run.args, [...CLAUDE_NO_USER_SETTINGS]), run.args.join(' '));
    const system = after1(run.args, '--system-prompt') ?? '';
    assert.ok(system.startsWith('You sort.'));
    assert.equal(system.split(NOT_THEIR_LOGIN_RULE).length - 1, 1, 'the rule is sent once');
  }
  assert.ok(sort.args.includes('--safe-mode'), 'its own setup stays off as asked');
  assert.ok(!codex.args.includes('--setting-sources'), 'a Claude flag only');
  assert.ok(codex.input.includes(NOT_THEIR_LOGIN_RULE));

  // The owner's own copy and the app: no change.
  const own = install(() => ({ text: 'ok' }));
  await callAi({ ...(await ask('sort')), agent: login('claude') });
  const args = own.runs[0].args;
  assert.ok(args.includes('--setting-sources'));
  assert.ok(!(after1(args, '--system-prompt') ?? '').includes(NOT_THEIR_LOGIN_RULE));
});

test("a scratch copy's every call carries none of the login's own setup, and gives the user's own name", async () => {
  // A copy where tools and read tools are on, so nothing is left out only because a switch is off.
  await setAccess({ agentTools: true, liveReads: true });
  await mem.startRun('run:wren', {});
  await mem.saveReveal('r:wren', 'run:wren', {
    name: 'Wren Okafor',
    headline: 'Someone with a garden',
    observations: [],
    questions: [],
    withheld: [],
    createdAt: '2026-11-01T00:00:00.000Z'
  } as unknown as import('@uuli/contract').Reveal);
  forgetOwnerNames();
  const servers: Record<string, string[]> = {};
  const fake = install((run) => {
    if (isProbe(run)) return { stdout: 'Usage\n' };
    const path = after1(run.args, '--mcp-config');
    const body = path
      ? (JSON.parse(readFileSync(path, 'utf8')) as SeenFile['body'])
      : { mcpServers: {} };
    servers[run.input] = Object.keys(body.mcpServers);
    return { text: 'ok' };
  });
  // The login's own MCP servers, in the file Claude reads them from.
  const agent = claudeWithServers();
  try {
    await asLiveScratch(async () => {
      const turn = await_turn.openTurn({
        agent,
        access: { sources: {}, folders: [], liveReads: true },
        firstLine: 1,
        now: new Date()
      })!;
      const paths = [
        { ...(await sealedAsk('change', 'Change the list.', 'p1')), tools: true, ...ASKS },
        { ...(await sealedAsk('chat', 'You chat.', 'p2')), live: turn },
        { ...(await sealedAsk('make', 'You make.', 'p3')), tools: true, ...ASKS },
        await sealedAsk('reveal', 'You reveal.', 'p4'),
        await sealedAsk('sort', 'You sort.', 'p5')
      ];
      for (const req of paths) await callAi({ ...req, agent, ms: 5000 });
    });
    const runs = calls(fake);
    assert.equal(runs.length, 5);
    for (const run of runs) {
      const what = `${run.input}: ${run.args.join(' ')}`;
      assert.ok(holds(run.args, [...CLAUDE_NO_USER_SETTINGS]), `no user settings, ${what}`);
      assert.equal(run.env?.ENABLE_CLAUDEAI_MCP_SERVERS, 'false', `no connectors, ${what}`);
      assert.ok(run.args.includes('--strict-mcp-config'), what);
      const system = after1(run.args, '--system-prompt') ?? '';
      assert.equal(system.split(NOT_THEIR_LOGIN_RULE).length - 1, 1, 'the rule is sent once');
      assert.ok(system.endsWith(notTheirLoginRule('Wren')), "with the user's own first name");
      assert.ok(!system.includes(TOOLS_RULE), 'no tools are offered, so none are promised');
    }
    // chat with tools, chat with read tools only, Make, the reveal, the sorter.
    assert.deepEqual(servers, { p1: [], p2: ['uuli-local'], p3: [], p4: [], p5: [] });
  } finally {
    await mem.db.query(`delete from reveals where id = 'r:wren'`);
    forgetOwnerNames();
  }
  // With no name from the reveal, the AI is told to leave it out.
  assert.match(notTheirLoginRule(null), /has not given the user's name: leave it out\.$/);

  // The owner's own copy: the login is the user's, so its tools and connectors are offered, each
  // asking first, and none of its user settings load, so no allow rule there skips the card.
  const own = install(() => ({ text: 'ok' }));
  await callAi({ ...(await ask('make')), agent, tools: true, ...ASKS });
  assert.equal(own.runs[0].env?.ENABLE_CLAUDEAI_MCP_SERVERS, undefined);
  assert.ok(holds(own.runs[0].args, [...CLAUDE_NO_USER_SETTINGS]));
  assert.ok(holds(own.runs[0].args, ['--permission-prompt-tool', PERMIT_TOOL]));
});

test('an AI app missing isolation flags gets no prompt', async () => {
  await setAccess({ agentOwnSetup: false });
  const fake = appWith(false);
  const agent = login('claude');
  assert.equal(await ownSetupFlags(agent), null);
  const first = await callAi({ ...(await ask('sort')), agent });
  const second = await callAi({ ...(await ask('sort')), agent });
  assert.ok(!first.ok && !second.ok);
  assert.equal(calls(fake).length, 0);
  assert.equal(fake.all.filter((r) => r.args[0] === '--help').length, 1);
});

test('a failed capability check blocks the call', async () => {
  await setAccess({ agentOwnSetup: false });
  const fake = install((run) => (run.args[0] === '--help' ? { code: 1 } : { text: 'ok' }), true);
  const agent = login('claude');
  assert.equal(await ownSetupFlags(agent), null);
  const r = await callAi({ ...(await ask('sort')), agent });
  assert.equal(r.ok, false);
  assert.equal(calls(fake).length, 0);
});

test('recorded keeps the tools a request reports, and a request that reports none could not tell', async () => {
  const start = {
    gate: await openGate('chat'),
    to: 'claude',
    profile: null,
    model: null,
    tools: true,
    ...ASKS,
    bytes: 10,
    pieces: null
  };
  const used = [{ server: 'linear', tool: 'save_issue', n: 2 }];
  const told = await recorded(start, async () => ({ ok: true, tokens: 1, toolsUsed: used }));
  const silent = await recorded(start, async () => ({ ok: true, tokens: 1 }));
  assert.ok(told.ledgerId && silent.ledgerId);

  const byId = new Map((await mem.egress({ limit: 10 })).map((r) => [r.id, r.toolsUsed]));
  assert.deepEqual(byId.get(told.ledgerId), used);
  assert.equal(byId.get(silent.ledgerId), null);
});

test('a tools-on Claude call streams and its ledger row names the tools used', async () => {
  // Shaped as a live `stream-json` run prints them, with invented values.
  const draft = (id: string) => ({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id,
          name: 'mcp__gmail__create_draft',
          input: { to: 'sam@example.invalid' }
        }
      ]
    }
  });
  const stdout = [
    draft('t1'),
    draft('t2'),
    draft('t1'),
    // A text answer is every text of the turn (`turnText`), never the result line alone.
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Drafted it.' }] } },
    {
      type: 'result',
      is_error: false,
      result: 'Drafted it.',
      usage: {
        input_tokens: 5,
        output_tokens: 3,
        cache_creation_input_tokens: 7,
        cache_read_input_tokens: 11
      }
    }
  ]
    .map((e) => JSON.stringify(e))
    .join('\n');
  const fake = install(() => ({ stdout }));
  const r = await callAi({ ...(await ask('make')), agent: login('claude'), tools: true, ...ASKS });
  assert.equal(r.ok && r.value, 'Drafted it.');
  const args = fake.runs[0].args;
  assert.ok(holds(args, ['--output-format', 'stream-json', '--verbose']));
  assert.ok(!args.includes('--include-partial-messages'));
  const [row] = await mem.egress({ limit: 1 });
  assert.deepEqual(row.toolsUsed, [{ server: 'gmail', tool: 'create_draft', n: 2, done: 0 }]);
  assert.deepEqual([row.cacheReadTokens, row.cacheWriteTokens, row.tokens], [11, 7, 26]);
});

describe('what the AI may read, chosen on the watch screen', () => {
  // How much of what the user types to their AI Uuli reads: the level Settings sets, the other reads
  // that must keep it, and turning it down, which stops the read and deletes nothing. Over a
  // throwaway memory; no home is read.
  before(emptyMemory);

  /** A choice made on the access screen, with documents off so a default would show. */
  const ACCESS: AccessChoice = {
    aiReadsText: true,
    sources: { agents: true },
    folders: [],
    deep: { documents: false, searches: true, aiPrompts: false, fullDisk: true }
  };

  const deep = async () =>
    (await (await memory()).getSetting<AccessChoice>('access'))?.deep as DeepChoice;
  const level = async () => ((await (await GET()).json()) as { ai: string }).ai;

  beforeEach(async () => {
    const mem = await memory();
    await mem.setSetting('access', ACCESS);
    await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
  });

  test(
    'Linux keeps local search separate from sending to an AI',
    { skip: process.platform !== 'linux' },
    async () => {
      const setup = async () => ((await (await GET()).json()) as { chatSetup?: string }).chatSetup;
      const mem = await memory();
      assert.equal(await setup(), 'connect');
      await mem.setSetting('access', { ...ACCESS, privateMode: true });
      assert.equal(await setup(), 'private-mode');
      const agent = { cli: 'codex' } as const;
      await mem.setSetting('access', { ...ACCESS, agent, privateMode: true });
      assert.equal(await setup(), 'private-mode');
      await mem.setSetting('access', { ...ACCESS, agent });
      assert.equal(await setup(), undefined);
      await mem.setSetting('access', { ...ACCESS, agent: { cli: 'ollama' }, privateMode: true });
      assert.equal(await setup(), undefined);
    }
  );

  test('the AI reads level sets both switches, and other reads keep it', async () => {
    assert.equal(await level(), 'off');
    await setReads({ ai: 'all' });
    assert.deepEqual([(await deep()).aiPrompts, (await deep()).aiTurns], [true, true]);
    assert.equal(await level(), 'all');

    await setReads({ messages: true });
    assert.equal((await deep()).aiTurns, true, 'turning Messages on keeps every message on');
    assert.equal((await deep()).documents, false, 'a switch nobody changed keeps its value');
    assert.equal((await deep()).fullDisk, true);

    await setReads({ ai: 'first' });
    assert.deepEqual([(await deep()).aiPrompts, (await deep()).aiTurns], [true, false]);
    assert.equal(await level(), 'first');

    await setReads({ ai: 'off' });
    assert.deepEqual([(await deep()).aiPrompts, (await deep()).aiTurns], [false, false]);
    assert.equal(await level(), 'off');
  });

  test('the watch route takes the AI reads level and refuses any other value', async () => {
    const post = (body: unknown) =>
      POST({
        request: new Request('http://127.0.0.1/api/watch', {
          method: 'POST',
          body: JSON.stringify(body)
        })
      } as Parameters<typeof POST>[0]);
    assert.equal((await post({ ai: 'all' })).status, 200);
    assert.equal(await level(), 'all');
    assert.equal((await post({ ai: 'everything' })).status, 400);
    assert.equal(await level(), 'all', 'a refused level changes nothing');
  });

  test('turning every typed turn off stops the read and keeps what was built until Forget', async () => {
    const mem = await memory();
    const now = new Date().toISOString();
    const { apply } = await import('../src/lib/server/truth/apply.ts');
    const topic = (id: `topic:${string}`, sources: string[]) => ({
      op: 'add' as const,
      claim: {
        subject: id,
        text: `Into ${id}`,
        source: 'uuli.topics' as const,
        force: 'states' as const,
        bound: 'sure' as const,
        saidAt: now,
        receipts: sources.map((source) => ({ source, detail: id })),
        handle: id
      }
    });
    await apply('test', [topic('topic:kiln', ['agents']), topic('topic:glaze', ['agents', 'git'])]);
    const before = await mem.claims({ sources: ['uuli.topics'] });

    await setReads({ ai: 'all' });
    await setReads({ ai: 'first' });

    assert.deepEqual([(await deep()).aiPrompts, (await deep()).aiTurns], [true, false]);
    assert.deepEqual(await mem.claims({ sources: ['uuli.topics'] }), before);
    assert.deepEqual(before.map((c) => c.subject).sort(), ['topic:glaze', 'topic:kiln']);
  });

  test('a deep choice made anywhere keeps every switch it does not change, and every message never outlives the first', () => {
    const stored = {
      documents: false,
      searches: true,
      aiPrompts: true,
      aiTurns: true,
      messages: true,
      calendar: false,
      fullDisk: true,
      mail: true
    };
    // The access screen's change: every switch it shows, and never every message.
    const screen = {
      documents: true,
      searches: true,
      aiPrompts: true,
      messages: false,
      calendar: false,
      fullDisk: true
    };
    assert.deepEqual(nextDeep(stored, screen), {
      documents: true,
      searches: true,
      aiPrompts: true,
      aiTurns: true,
      messages: false,
      calendar: false,
      fullDisk: true,
      mail: true,
      mailAttachments: false
    });
    const firstOff = nextDeep(stored, { ...screen, aiPrompts: false });
    assert.equal(firstOff.aiTurns, false);
    assert.equal(
      nextDeep(firstOff, screen).aiTurns,
      false,
      'a later yes to the first message never turns every message back on'
    );
    assert.deepEqual(nextDeep(undefined, {}), {
      documents: true,
      searches: true,
      aiPrompts: false,
      aiTurns: false,
      messages: false,
      calendar: false,
      fullDisk: false,
      mail: false,
      mailAttachments: false
    });
  });

  test('turning off what you ask your AI says that every message is off too, only when it was on', () => {
    assert.equal(
      readsOffLine({ aiPrompts: true, aiTurns: true }, AI_READS.off),
      'Everything you type to your AI is off too. Switch it on again if you want it.'
    );
    assert.equal(readsOffLine({ aiPrompts: true, aiTurns: false }, AI_READS.off), null);
    assert.equal(readsOffLine(AI_READS.off, { aiPrompts: true, aiTurns: false }), null);
    assert.equal(
      readsOffLine(AI_READS.all, AI_READS.first),
      null,
      'the child alone off says nothing'
    );
  });
});

describe('no AI picked', () => {
  // With no AI picked, every place that needs one says the same line, and it names where the AI is
  // picked. A made-up home and memory, and a stand-in AI app that must never be asked.
  before(emptyMemory);

  test('every place that needs the AI says the same words when none is picked', async () => {
    await (
      await memory()
    ).setSetting('access', { aiReadsText: true, sources: {}, folders: [] } satisfies AccessChoice);
    await (
      await memory()
    ).db.query(
      `insert into keepers (id, kind, title) values ('k-marco', 'ask', 'Send Marco the deck')`
    );
    const fake = fakeCli(() => ({ value: {} }));
    useCliRunner(fake.runner);
    assert.deepEqual(await writeDraft('reply', 'x'), { error: NO_AI });
    assert.deepEqual(await askMirror(), { error: NO_AI });
    assert.deepEqual(await overlayAsk('draft', {}), { error: NO_AI });
    // A chat says the line too, and asks nothing first: no recall, no gate, so no ledger row.
    assert.deepEqual(await answerQuestion({ question: 'What did Marco ask me?' }), {
      answer: NO_AI,
      sources: [],
      cites: null,
      held: [],
      failed: true
    });
    assert.deepEqual(await prepareReply('k-marco'), { ok: false, why: 'no-ai' });
    assert.equal(fake.runs.length, 0);
    const rows = await (
      await memory()
    ).db.query<{ n: number }>('select count(*)::int as n from egress');
    assert.equal(rows.rows[0].n, 0, 'nothing was written to the ledger');
  });

  test('the no-AI line links to AI providers and reads the same with the link as without', () => {
    assert.equal(NO_AI_LINE.text, 'Settings');
    assert.equal(NO_AI_LINE.href, '/settings#connect');
    assert.equal(NO_AI_LINE.before + NO_AI_LINE.text + NO_AI_LINE.after, NO_AI);
    assert.equal(NO_AI, 'Uuli has no AI to use yet. Pick one in Settings, under AI providers.');
  });
});

test('a call that leaves user settings out gives back only their sign-in part', async () => {
  // An invented work login that signs in through a key command and a company gateway.
  const dir = join(home, '.claude-work');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const settings = (body: unknown) =>
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(body));
  settings({
    apiKeyHelper: '/usr/local/bin/work-key',
    env: {
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      ANTHROPIC_AUTH_TOKEN: 'invented-gateway-token',
      CLAUDE_CODE_USE_BEDROCK: '1',
      NODE_OPTIONS: '--require ./not-loaded.js',
      MCP_TIMEOUT: '1',
      AWS_REGION: 7
    },
    permissions: { allow: ['mcp__cal'], defaultMode: 'bypassPermissions' },
    hooks: { PreToolUse: [] },
    enabledPlugins: { 'helper@market': true }
  });
  const agent: AgentChoice = { cli: 'claude', profileDir: dir };
  let seen: unknown = null;
  const fake = install((run) => {
    const file = after1(run.args, '--settings');
    if (file)
      seen = {
        body: JSON.parse(readFileSync(file, 'utf8')) as unknown,
        mode: statSync(file).mode & 0o777
      };
    return { text: 'ok' };
  });
  await callAi({ ...(await ask('make')), agent, tools: true, ...ASKS });
  const args = calls(fake)[0].args;
  assert.ok(holds(args, [...CLAUDE_NO_USER_SETTINGS]), 'user settings stay out');
  assert.ok(!args.join(' ').includes('invented-gateway-token'), 'never in argv');
  assert.deepEqual(seen, {
    body: {
      apiKeyHelper: '/usr/local/bin/work-key',
      env: {
        ANTHROPIC_BASE_URL: 'https://gateway.example',
        ANTHROPIC_AUTH_TOKEN: 'invented-gateway-token',
        CLAUDE_CODE_USE_BEDROCK: '1'
      }
    },
    mode: 0o600
  });

  // Settings with no sign-in part add nothing.
  settings({ permissions: { allow: ['mcp__cal'] } });
  const plain = install(() => ({ text: 'ok' }));
  await callAi({ ...(await ask('make')), agent, tools: true, ...ASKS });
  assert.ok(!calls(plain)[0].args.includes('--settings'));

  // Ordinary calls also keep the sign-in helper while excluding the rest of user settings.
  settings({ apiKeyHelper: '/usr/local/bin/work-key' });
  const off = install(() => ({ text: 'ok' }));
  await callAi({ ...(await ask('sort')), agent });
  assert.ok(calls(off)[0].args.includes('--settings'));
});

test('Unified and legacy Grok stream chat and return structured results in fresh, private runs', async () => {
  const profileDir = join(home, '.grok');
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(profileDir, 'auth.json'),
    JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
  );
  writeFileSync(join(profileDir, 'config.toml'), '[mcp_servers.untrusted]');
  const agent: AgentChoice = { cli: 'grok', profileDir };
  const turn = await_turn.openTurn({
    agent,
    access: { sources: {}, folders: [], liveReads: true },
    firstLine: 1,
    now: new Date()
  })!;
  const folders: string[] = [];
  const emitted: unknown[] = [];
  const loginFolders: string[] = [];
  useCliRunner(async (run) => {
    const ok = (stdout: string) => ({ stdout, code: 0, stderr: '', timedOut: false });
    if (run.args[0] === '--version')
      return ok(
        folders.length
          ? 'grok 1.0.77 (50ca579fa996) [stable]'
          : 'grok 2.0.31 (6601fc1d2a9d, public 1.0.122) [unified]'
      );
    assert.equal(run.cli, 'grok');
    assert.equal((await rows()).at(-1)?.ok, null);
    assert.equal(run.input, '');
    if (!run.args.includes('--json-schema')) {
      assert.equal(after1(run.args, '--model'), 'grok-test');
      assert.equal(after1(run.args, '--reasoning-effort'), 'high');
    }
    assert.ok(holds(run.args, ['--tools', 'todo_write']));
    assert.ok(holds(run.args, ['--permission-mode', 'dontAsk']));
    assert.ok(holds(run.args, ['--sandbox', 'uuli']));
    assert.ok(holds(run.args, ['--output-format', 'streaming-messages-json']));
    for (const flag of [
      '--no-auto-update',
      '--no-subagents',
      '--disable-web-search',
      '--include-partial-messages'
    ])
      assert.ok(run.args.includes(flag));
    assert.equal(run.args.join(' ').includes('Sort this.'), false);
    const dir = run.env!.GROK_HOME;
    const policy = readFileSync(join(dir, 'sandbox.toml'), 'utf8');
    assert.match(policy, /extends = "strict"/);
    const [login] = JSON.parse(policy.match(/^read_only = (.+)$/m)![1]);
    loginFolders.push(login);
    if (process.platform === 'linux') assert.equal(dirname(login), dirname(profileDir));
    assert.ok(!policy.includes(profileDir));
    assert.deepEqual(readdirSync(login), ['auth.json']);
    assert.equal(statSync(login).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, 'auth.json')).ino, statSync(join(profileDir, 'auth.json')).ino);
    assert.equal(
      statSync(join(login, 'auth.json')).ino,
      statSync(join(profileDir, 'auth.json')).ino
    );
    assert.equal(run.env!.HOME, run.cwd);
    folders.push(dir);
    assert.notEqual(dir, profileDir);
    assert.ok(!readFileSync(join(dir, 'config.toml'), 'utf8').includes('untrusted'));
    const file = after1(run.args, '--prompt-file')!;
    const definition = after1(run.args, '--agent')!;
    const live = !run.args.includes('--json-schema');
    const settings = readFileSync(definition, 'utf8');
    assert.equal(settings.includes(turn.token), live);
    assert.equal(settings.includes('uuli-local'), live);
    assert.equal(run.args.join(' ').includes(turn.token), false);
    assert.equal(holds(run.args, ['--allow', 'MCPTool(uuli-local__*)']), live);
    assert.equal(settings.includes('untrusted'), false);
    for (const path of [file, definition]) assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, 'utf8'), 'Sort this.');
    assert.match(readFileSync(definition, 'utf8'), /You sort\./);
    const events = run.args.includes('--json-schema')
      ? [{ type: 'result', result: '{"answer":"ready"}', is_error: false }]
      : [
          { type: 'assistant', message: { content: [{ type: 'text', text: 'Ready.' }] } },
          { type: 'result', is_error: false, result: 'Ready.' }
        ];
    const lines = events.map((e) => JSON.stringify(e));
    for (const line of lines) run.onLine?.(line);
    return ok(lines.join('\n'));
  });
  const chat = await callAi({
    ...(await ask('chat')),
    agent,
    model: 'grok-test',
    effort: 'high',
    live: turn,
    onLine: (e) => emitted.push(e)
  });
  assert.equal(chat.ok && chat.value, 'Ready.');
  assert.equal(emitted.length, 2);
  const reveal = await callAi({
    ...(await ask('reveal')),
    agent,
    schema: { type: 'object', properties: { answer: { type: 'string' } } }
  });
  assert.deepEqual(reveal.ok && reveal.value, { answer: 'ready' });
  assert.equal(new Set(folders).size, 2);
  assert.ok(folders.every((path) => !existsSync(path)));
  assert.equal(loginFolders.length, 2);
  assert.ok(loginFolders.every((path) => !existsSync(path)));
  assert.equal(statSync(join(profileDir, 'auth.json')).nlink, 1);
  assert.equal(readFileSync(join(profileDir, 'config.toml'), 'utf8'), '[mcp_servers.untrusted]');
});

test('Grok Auto alone runs in an approved checkout, resumes a thread and counts the last context', async () => {
  const profileDir = join(home, '.grok-project');
  const folder = join(home, 'Garden');
  mkdirSync(profileDir, { mode: 0o700 });
  mkdirSync(folder);
  writeFileSync(
    join(profileDir, 'auth.json'),
    JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
  );
  const agent: AgentChoice = { cli: 'grok', profileDir };
  const session = crypto.randomUUID();
  let accepted = '';
  let finished = false;
  let launched = 0;
  const windows: unknown[] = [];
  const native: import('../src/lib/server/ai/native-work.ts').NativeWork = {
    trusted: true,
    folder,
    provider: 'grok',
    current: () => true,
    review: async () => {},
    command: async () => false,
    connection: () => false,
    addConnection: () => false,
    thread: {
      resume: session,
      prompt: 'Next step.',
      accept: (id) => {
        accepted = id;
      },
      finish: async () => {
        finished = true;
      }
    }
  };
  const open = (mode: 'plan' | 'ask' | 'edits' | 'approve' | 'auto') =>
    await_turn.openTurn({
      chat: 'test',
      mode,
      agent,
      access: { agent, sources: {}, folders: [], liveReads: true, liveWrites: true },
      firstLine: 1,
      now: new Date()
    })!;
  let turn = open('auto');
  turn.native = native;
  let expectPreview = false;
  useCliRunner(async (run) => {
    const ok = (stdout: string) => ({ stdout, code: 0, stderr: '', timedOut: false });
    if (run.args[0] === '--version') return ok('grok 1.0.77');
    launched++;
    assert.equal(run.native, native);
    assert.equal(run.env?.GROK_HOME, profileDir);
    assert.ok(holds(run.args, ['--cwd', folder]));
    assert.ok(holds(run.args, ['--permission-mode', 'auto']));
    assert.ok(holds(run.args, ['-r', session]));
    assert.ok(holds(run.args, ['--allow', 'MCPTool(uuli-local__*)']));
    for (const flag of [
      '--always-approve',
      '--sandbox',
      '--tools',
      '--no-subagents',
      '--disable-web-search'
    ])
      assert.ok(!run.args.includes(flag));
    const file = after1(run.args, '--prompt-file')!;
    const definition = after1(run.args, '--agent')!;
    assert.equal(readFileSync(file, 'utf8'), 'Next step.');
    const instructions = readFileSync(definition, 'utf8');
    assert.ok(holds(run.args, ['--deny', 'MCPTool(uuli__*)']));
    assert.ok(!holds(run.args, ['--allow', 'MCPTool(uuli__*)']));
    assert.match(instructions, /exact prefix uuli-local__/);
    if (launched === 3)
      return ok(
        JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          stop_reason: 'cancelled',
          is_error: true,
          errors: ['cancelled']
        })
      );
    assert.equal(instructions.includes('folder_settings inspect with changedPaths'), expectPreview);
    if (expectPreview) {
      assert.match(
        instructions,
        /Before declaring a capability.*another install.*--help.*subcommand --help.*safe read-only check/
      );
      assert.match(
        instructions,
        /Prefer run_cli with the saved connection.*Never extract credentials/
      );
      assert.match(
        instructions,
        /folder_settings propose.*one sandboxed service.*dev_server start/
      );
      assert.match(instructions, /Skip backend.*docs-only.*Respect declines/);
    }
    assert.ok(instructions.includes(turn.token));
    assert.ok(!run.args.join(' ').includes(turn.token));
    for (const path of [file, definition]) {
      assert.equal(dirname(path), join(run.cwd, '.grok'));
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }
    assert.deepEqual(readdirSync(folder), []);
    const events = [
      { type: 'system', subtype: 'init', session_id: session },
      {
        type: 'assistant',
        message: { model: 'grok-4.7', usage: { input_tokens: 500, output_tokens: 100 } }
      },
      {
        type: 'assistant',
        message: {
          model: 'grok-4.7',
          usage: { input_tokens: 200, cache_read_input_tokens: 512, output_tokens: 24 },
          content: [{ type: 'text', text: 'Ready.' }]
        }
      },
      {
        type: 'result',
        result: 'Ready.',
        usage: { input_tokens: 700, cache_read_input_tokens: 512, output_tokens: 124 },
        is_error: false
      }
    ].map((e) => JSON.stringify(e));
    for (const line of events) run.onLine?.(line);
    return ok(events.join('\n'));
  });
  const result = await callAi({
    ...(await ask('chat')),
    ...ASKS,
    agent,
    live: turn,
    onLine: (e) => {
      if (e.type === 'context.window') windows.push(e);
    }
  });
  assert.ok(result.ok);
  assert.equal(result.tokens, 1336);
  assert.equal((await (await memory()).egress({ limit: 1 }))[0].cacheReadTokens, 512);
  assert.equal(accepted, session);
  assert.ok(finished);
  assert.deepEqual(windows.at(-1), { type: 'context.window', used: 736, limit: 256000 });
  expectPreview = true;
  turn = open('auto');
  turn.native = native;
  turn.write!.session = { folder, chat: 'test', worktree: { folder } } as NonNullable<
    typeof turn.write
  >['session'];
  // Trusted Markdown requests carry the native rule in the sealed system prompt.
  const { NATIVE_CLI_RULE } = await import('../src/lib/server/live/cli-rule.ts');
  const worktree = await callAi({
    ...(await sealedAsk('chat', NATIVE_CLI_RULE, 'Sort this.')),
    ms: 5000,
    ...ASKS,
    agent,
    live: turn
  });
  assert.ok(worktree.ok);
  turn = open('auto');
  turn.native = native;
  const cancelled = await callAi({ ...(await ask('chat')), ...ASKS, agent, live: turn });
  assert.equal(!cancelled.ok && cancelled.why, 'canceled');
  for (const mode of ['plan', 'ask', 'edits', 'approve', 'auto'] as const) {
    const live = open(mode);
    live.native = { ...native, current: () => mode !== 'auto' };
    const rejected = await callAi({ ...(await ask('chat')), ...ASKS, agent, live });
    assert.ok(!rejected.ok);
  }
  assert.equal(launched, 3);
});

test('a missing Grok login asks for sign-in before sending the chat', async () => {
  const profileDir = join(home, '.grok-missing');
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  useCliRunner(async (run) => {
    assert.deepEqual(run.args, ['--version']);
    return { stdout: 'grok 1.0.77', stderr: '', code: 0, timedOut: false };
  });
  const out = await callAi({ ...(await ask('chat')), agent: { cli: 'grok', profileDir } });
  assert.equal(!out.ok && out.why, 'sign-in');
});

test('a Grok version without prompt files cannot receive the prompt', async () => {
  const profileDir = join(home, '.grok');
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  let runs = 0;
  useCliRunner(async (run) => {
    runs++;
    assert.deepEqual(run.args, ['--version']);
    return { stdout: 'grok 1.0.76', stderr: '', code: 0, timedOut: false };
  });
  const out = await callAi({ ...(await ask('chat')), agent: { cli: 'grok', profileDir } });
  assert.equal(out.ok, false);
  assert.equal(runs, 1);
});

test('Grok rechecks the expiration after one shared renewal, including a false success', async () => {
  const { grokReady } = await import('../src/lib/server/grok-login.ts');
  const profile = mkdtempSync(join(root, 'expired-'));
  const auth = join(profile, 'auth.json');
  const save = (expires_at: string) =>
    writeFileSync(auth, JSON.stringify({ test: { expires_at } }));
  save('2001-01-01T00:00:00Z');
  let calls = 0;
  const renew = async (args: string[]) => {
    calls++;
    assert.deepEqual(args, ['models', '--leader-socket', join(profile, 'leader.sock')]);
  };
  assert.deepEqual(
    await Promise.all([grokReady(profile, 1000, renew), grokReady(profile, 1000, renew)]),
    [false, false]
  );
  assert.equal(calls, 1);
  assert.ok(await grokReady(profile, 1000, async () => save('2099-01-01T00:00:00Z')));
});

test('a linked Docker socket stays on the Grok sandbox deny list without changing the real home', async () => {
  const { grokSocketHome } = await import('../src/lib/server/ai/grok.ts');
  const { symlinkSync, readlinkSync } = await import('node:fs');
  const fake = mkdtempSync(join(root, 'grok-home-'));
  const socket = join(fake, 'socket');
  symlinkSync('engine/docker.sock', socket);
  grokSocketHome(fake, socket);
  assert.equal(readlinkSync(join(fake, '.docker', 'run')), join(fake, 'engine'));
});
