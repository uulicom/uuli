import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';

const root = useThrowawayHome('antigravity');
const home = process.env.HOME!;
const agyProfile = join(home, '.gemini', 'antigravity-cli');
mkdirSync(agyProfile, { recursive: true });
const initialSettings = JSON.stringify({ model: 'gemini-4-neon-high', agentMode: 'accept-edits' });
writeFileSync(join(agyProfile, 'settings.json'), initialSettings);
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { agyAccount, defaultProfileDir, profileLabelFor } = await import('@uuli/funnel');
const { findProfiles } = await import('../../../packages/funnel/src/agents-detect.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
const { providerDrivers } = await import('../src/lib/server/ai/provider-driver.ts');
const {
  AGY_FALLBACK_MODELS,
  agyAnswer,
  agyResultMeta,
  agyStreamAdapter,
  agyToolsUsed,
  parseAgyModels,
  useAgyModelLister
} = await import('../src/lib/server/ai/antigravity.ts');
const { openTurn } = await import('../src/lib/server/live/turn.ts');
await import('./no-codex-system-files.ts');

const AGY_AGENT: AgentChoice = { cli: 'agy', profileDir: agyProfile };

describe('Antigravity detection and model discovery', () => {
  after(() => useAgyModelLister(null));

  test('uses ~/.gemini/antigravity-cli as default profile dir and discovers profiles', async () => {
    assert.equal(defaultProfileDir(home, 'agy'), agyProfile);
    assert.equal(profileLabelFor({ cli: 'agy', profileDir: agyProfile }, home), 'Default');
    const found = await findProfiles(home, 'agy');
    assert.deepEqual(found, [agyProfile]);
  });

  test('parses agy login --status output', () => {
    assert.equal(
      agyAccount('Signed in as robin.example@example.com (Google OAuth).\n', true),
      'robin.example@example.com'
    );
    assert.equal(agyAccount('Signed in.\n', true), 'signed in');
    assert.equal(agyAccount('Not signed in.\n', false), null);
  });

  test('parses agy models output including spinner fragments', () => {
    const raw = [
      '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high            Gemini Neon (High)',
      'gemini-4-neon-xhigh           Gemini Neon (XHigh)',
      'gemini-pro-orchestrator-neon  Orchestrator (Neon)'
    ].join('\n');
    const parsed = parseAgyModels(raw);
    assert.equal(parsed.length, 3);
    assert.deepEqual(parsed[0], {
      id: 'gemini-4-neon-high',
      label: 'Gemini Neon (High)',
      efforts: [],
      defaultEffort: ''
    });
    assert.deepEqual(parsed[2], {
      id: 'gemini-pro-orchestrator-neon',
      label: 'Orchestrator (Neon)',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: ''
    });
  });

  test('provider driver discovers dynamic models and reads settings.json defaults', async () => {
    useAgyModelLister(
      async () =>
        'gemini-4-neon-high   Gemini Neon (High)\ngemini-4-hydrogen-medium   Gemini Hydrogen (Medium)\n'
    );
    const out = await providerDrivers.agy.discoverModels({ profileDir: agyProfile });
    assert.equal(out.inherited.model, 'gemini-4-neon-high');
    assert.deepEqual(
      out.models.map((m) => m.id),
      ['gemini-4-neon-high', 'gemini-4-hydrogen-medium']
    );
  });

  test('falls back to default model list when lister fails', async () => {
    useAgyModelLister(async () => null);
    const out = await providerDrivers.agy.discoverModels({ profileDir: agyProfile });
    assert.equal(out.models.length, AGY_FALLBACK_MODELS.length);
  });
});

describe('Antigravity stream parsing and tool accounting', () => {
  const sampleStream = [
    JSON.stringify({
      event: 'init',
      conversation_id: '11111111-2222-4333-8444-555555555555',
      init: { model: 'gemini-4-neon-high' }
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'ACTIVE',
        step_type: 'mcp_tool',
        mcp_server_name: 'uuli-local',
        mcp_tool_name: 'search_memory',
        tool_input: { query: 'plans' }
      }
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'DONE',
        step_type: 'mcp_tool',
        mcp_server_name: 'uuli-local',
        mcp_tool_name: 'search_memory',
        tool_output: 'Found 2 lines'
      }
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'agent_response',
        text_delta: 'Hello '
      }
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'DONE',
        step_type: 'agent_response',
        text_delta: 'world'
      }
    }),
    JSON.stringify({
      event: 'result',
      result: {
        conversation_id: '11111111-2222-4333-8444-555555555555',
        status: 'SUCCESS',
        response: 'Hello world',
        structured_output: { answer: 'Hello world', sources: [] },
        duration_seconds: 1.5,
        num_turns: 2,
        usage: {
          input_tokens: 1200,
          output_tokens: 45,
          thinking_tokens: 15,
          cache_read_tokens: 400,
          total_tokens: 1245
        }
      }
    })
  ].join('\n');

  test('extracts structured output, metadata and tool usage', () => {
    const meta = agyResultMeta(sampleStream);
    assert.equal(meta.conversationId, '11111111-2222-4333-8444-555555555555');
    assert.equal(meta.numTurns, 2);
    assert.equal(meta.durationMs, 1500);
    assert.deepEqual(agyAnswer<{ answer: string; sources: number[] }>(sampleStream, true), {
      ok: true,
      value: { answer: 'Hello world', sources: [] }
    });
    assert.deepEqual(agyAnswer<string>(sampleStream, false), {
      ok: true,
      value: 'Hello world'
    });
    assert.deepEqual(agyToolsUsed(sampleStream), [
      { server: 'uuli-local', tool: 'search_memory', n: 1, done: 1 }
    ]);
  });

  test('adapts agy NDJSON into normalized stream events and captures conversation_id', () => {
    const events: Record<string, unknown>[] = [];
    let convId = '';
    const adapt = agyStreamAdapter((e) => events.push(e), {
      onConversationId: (id) => (convId = id)
    });
    for (const line of sampleStream.split('\n')) adapt(line);
    assert.equal(convId, '11111111-2222-4333-8444-555555555555');
    assert.ok(events.some((e) => e.type === 'assistant'));
    assert.ok(events.some((e) => e.type === 'user'));
    assert.ok(events.some((e) => e.type === 'result'));
  });
});

describe('callAi integration with Antigravity', () => {
  before(emptyMemory);
  beforeEach(async () => {
    const mem = await memory();
    await mem.db.query('delete from egress');
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      agent: AGY_AGENT,
      aiReadsText: true,
      liveReads: true
    } satisfies AccessChoice);
  });
  after(() => useCliRunner(null));

  test('runs isolated non-native structured call, writes ledger row and never mutates settings.json', async () => {
    let seen: CliRun | null = null;
    let schemaContents = '';
    let settingsMode = 0;
    useCliRunner(async (run) => {
      seen = run;
      const sIdx = run.args.indexOf('--json-schema');
      assert.ok(sIdx >= 0, 'passed --json-schema');
      schemaContents = readFileSync(run.args[sIdx + 1], 'utf8');
      const setIdx = run.args.indexOf('--settings');
      assert.ok(setIdx >= 0, 'passed --settings');
      settingsMode = statSync(run.args[setIdx + 1]).mode & 0o777;
      const lines = [
        JSON.stringify({ event: 'init', conversation_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }),
        JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            status: 'SUCCESS',
            response: '{"answer":"Ready"}',
            structured_output: { answer: 'Ready' },
            usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 }
          }
        })
      ];
      for (const l of lines) run.onLine?.(l);
      return { code: 0, stdout: lines.join('\n'), stderr: '', timedOut: false };
    });

    const gate = await openGate('chat');
    const sealed = await gate.seal({ system: ['You are Uuli.'], prompt: ['Say ready.'] });
    const res = await callAi<{ answer: string }>({
      agent: AGY_AGENT,
      system: sealed.system,
      prompt: sealed.prompt,
      model: 'gemini-4-neon-high',
      schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
      ms: 5000
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.value, { answer: 'Ready' });
    assert.equal(res.tokens, 120);
    assert.ok(seen);
    assert.equal((seen as CliRun).cli, 'agy');
    assert.ok((seen as CliRun).args.includes('--sandbox'));
    assert.ok((seen as CliRun).args.includes('--no-server'));
    assert.ok((seen as CliRun).args.includes('--disable-slash-commands'));
    assert.ok((seen as CliRun).args.includes('--model'));
    assert.equal(settingsMode, 0o600);
    assert.match(schemaContents, /"answer"/);
    assert.equal(readFileSync(join(agyProfile, 'settings.json'), 'utf8'), initialSettings);

    const rows = await (await memory()).egress({ limit: 5 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].to, 'agy');
    assert.equal(rows[0].ok, true);
    assert.equal(rows[0].tokens, 120);
  });

  test('wires private .agents/mcp_config.json for Uuli live turn tools and cleans up', async () => {
    let mcpJson = '';
    let runCwd = '';
    useCliRunner(async (run) => {
      runCwd = run.cwd;
      const mcpPath = join(run.cwd, '.agents', 'mcp_config.json');
      mcpJson = readFileSync(mcpPath, 'utf8');
      assert.ok(!run.args.join(' ').includes('Bearer'), 'token must never appear in argv');
      const lines = [
        JSON.stringify({ event: 'init', conversation_id: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee' }),
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: 1,
            state: 'DONE',
            step_type: 'mcp_tool',
            mcp_server_name: 'uuli-local',
            mcp_tool_name: 'list_items'
          }
        }),
        JSON.stringify({
          event: 'result',
          result: {
            status: 'SUCCESS',
            response: 'You have 1 task.',
            usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 }
          }
        })
      ];
      for (const l of lines) run.onLine?.(l);
      return { code: 0, stdout: lines.join('\n'), stderr: '', timedOut: false };
    });

    const access: AccessChoice = {
      sources: {},
      folders: [],
      agent: AGY_AGENT,
      aiReadsText: true,
      liveReads: true
    };
    const live = openTurn({
      agent: AGY_AGENT,
      access,
      firstLine: 1,
      now: new Date(),
      signal: new AbortController().signal
    });
    assert.ok(live, 'opened live turn');
    const streamed: Record<string, unknown>[] = [];
    const gate = await openGate('chat');
    const sealed = await gate.seal({ system: ['You are Uuli.'], prompt: ['What is on my list?'] });
    const res = await callAi<string>({
      agent: AGY_AGENT,
      system: sealed.system,
      prompt: sealed.prompt,
      live,
      onLine: (ev) => streamed.push(ev),
      ms: 5000
    });

    assert.equal(res.ok, true);
    assert.equal(res.value, 'You have 1 task.');
    assert.deepEqual(res.toolsUsed, [{ server: 'uuli-local', tool: 'list_items', n: 1, done: 1 }]);
    const parsedMcp = JSON.parse(mcpJson);
    assert.ok(parsedMcp.mcpServers['uuli-local'].serverUrl.endsWith('/mcp/local'));
    assert.equal(parsedMcp.mcpServers['uuli-local'].headers.Authorization, 'Bearer ' + live.token);
    assert.ok(streamed.length > 0);
    assert.equal(existsSync(runCwd), false, 'private call dir removed after call');
  });

  test('maps agy sign-in and quota failures cleanly', async () => {
    useCliRunner(async () => ({
      code: 1,
      stdout: '',
      stderr: 'Error: not signed in. Please run agy login.',
      timedOut: false
    }));
    const gate = await openGate('panel');
    const sealed = await gate.seal({ system: ['Sys'], prompt: ['Hi'] });
    const signIn = await callAi<string>({
      agent: AGY_AGENT,
      system: sealed.system,
      prompt: sealed.prompt,
      ms: 5000
    });
    assert.deepEqual(signIn, { ok: false, why: 'sign-in', ledgerId: signIn.ledgerId });
    assert.ok(signIn.ledgerId);

    useCliRunner(async () => ({
      code: 1,
      stdout: '',
      stderr: 'RESOURCE_EXHAUSTED: quota exceeded',
      timedOut: false
    }));
    const gate2 = await openGate('panel');
    const sealed2 = await gate2.seal({ system: ['Sys'], prompt: ['Hi'] });
    const limit = await callAi<string>({
      agent: AGY_AGENT,
      system: sealed2.system,
      prompt: sealed2.prompt,
      ms: 5000
    });
    assert.equal(limit.ok, false);
    if (!limit.ok) assert.equal(limit.why, 'limit');
  });
});
