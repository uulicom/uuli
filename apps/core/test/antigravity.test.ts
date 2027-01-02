import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs';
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
const { applyNativeEnvironment, useCliRunner } = await import('../src/lib/server/ai/run.ts');
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
const { providerDrivers } = await import('../src/lib/server/ai/provider-driver.ts');
const {
  AGY_FALLBACK_MODELS,
  agyAnswer,
  agyContextLimit,
  agyResultMeta,
  agyStreamAdapter,
  agyToolsUsed,
  agyTurn,
  parseAgyModels,
  refreshAgyPlanUsage,
  resolveAgyModel,
  useAgyModelLister,
  useAgyUsageReader
} = await import('../src/lib/server/ai/antigravity.ts');
const { tokenCounts } = await import('../src/lib/server/ai/call-log.ts');
const { clearPlan, planUsage } = await import('../src/lib/server/ai/plan-usage.ts');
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

  test('groups agy models reasoning variants into clean base models with efforts', () => {
    const raw = [
      '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high            Gemini Neon (High)',
      'gemini-4-neon-xhigh           Gemini Neon (XHigh)',
      'gemini-4-neon-medium          Gemini Neon (Medium)',
      'gemini-4-neon-low             Gemini Neon (Low)',
      'gemini-4-carbon-medium        Gemini Carbon (Medium)',
      'gemini-4-carbon-high          Gemini Carbon (High)',
      'gemini-4-carbon-low           Gemini Carbon (Low)',
      'gemini-pro-orchestrator-neon  Orchestrator (Neon)',
      'claude-opus-5-5-low           Claude Opus 5.5 (Low)',
      'claude-opus-5-5-medium        Claude Opus 5.5 (Medium)',
      'claude-opus-5-5-high          Claude Opus 5.5 (High)'
    ].join('\n');
    const parsed = parseAgyModels(raw);
    assert.deepEqual(parsed, [
      {
        id: 'gemini-4-neon',
        label: 'Gemini Neon',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high'
      },
      {
        id: 'gemini-4-carbon',
        label: 'Gemini Carbon',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        id: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon)',
        efforts: [],
        defaultEffort: ''
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      }
    ]);
  });

  test('provider driver normalizes suffixed settings.json model into base model plus reasoning effort', async () => {
    useAgyModelLister(async () =>
      [
        'gemini-4-neon-high          Gemini Neon (High)',
        'gemini-4-neon-xhigh         Gemini Neon (XHigh)',
        'gemini-4-neon-low           Gemini Neon (Low)',
        'gemini-4-hydrogen-medium    Gemini Hydrogen (Medium)',
        'gemini-pro-orchestrator     Orchestrator (Carbon)'
      ].join('\n')
    );
    const out = await providerDrivers.agy.discoverModels({ profileDir: agyProfile });
    assert.deepEqual(out.inherited, { model: 'gemini-4-neon', effort: 'high' });
    assert.deepEqual(
      out.models.map((m) => m.id),
      ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-pro-orchestrator']
    );
    assert.deepEqual(resolveAgyModel('gemini-4-neon', 'xhigh'), { model: 'gemini-4-neon-xhigh' });
    assert.deepEqual(resolveAgyModel('gemini-4-neon', ''), { model: 'gemini-4-neon-high' });
    assert.deepEqual(resolveAgyModel('gemini-pro-orchestrator', 'high'), {
      model: 'gemini-pro-orchestrator',
      effort: 'high'
    });
  });

  test('falls back to grouped default model list when lister fails', async () => {
    useAgyModelLister(async () => null);
    const out = await providerDrivers.agy.discoverModels({ profileDir: agyProfile });
    assert.equal(out.models.length, AGY_FALLBACK_MODELS.length);
    assert.deepEqual(out.inherited, { model: 'gemini-4-neon', effort: 'high' });
  });

  test('defaults inherited model and reasoning when settings.json omits model', async () => {
    const emptyProfile = join(home, '.gemini', 'antigravity-empty');
    mkdirSync(emptyProfile, { recursive: true });
    writeFileSync(join(emptyProfile, 'settings.json'), JSON.stringify({ trustedWorkspaces: [] }));
    useAgyModelLister(
      async () =>
        'gemini-4-neon-high  Gemini Neon (High)\ngemini-4-neon-xhigh  Gemini Neon (XHigh)\ngemini-4-neon-low  Gemini Neon (Low)\n'
    );
    const out = await providerDrivers.agy.discoverModels({ profileDir: emptyProfile });
    assert.deepEqual(out.inherited, { model: 'gemini-4-neon', effort: 'high' });
  });

  test('reads 5h and weekly quota windows from agy usage --json', async () => {
    clearPlan(AGY_AGENT);
    const futureWeek = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
    const future5h = new Date(Date.now() + 4 * 3600_000).toISOString();
    useAgyUsageReader(async () =>
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  { window: 'weekly', remaining_fraction: 0.875, reset_time: futureWeek },
                  { window: '5h', remaining_fraction: 0.625, reset_time: future5h }
                ]
              },
              {
                name: 'Claude and GPT models',
                buckets: [
                  { window: 'weekly', remaining_fraction: 0.5, reset_time: futureWeek },
                  { window: '5h', remaining_fraction: 0.25, reset_time: future5h }
                ]
              }
            ]
          }
        }
      })
    );
    try {
      await refreshAgyPlanUsage(AGY_AGENT, 'gemini-4-neon');
      const gemini = planUsage(AGY_AGENT);
      assert.equal(gemini?.week?.left, 87.5);
      assert.equal(gemini?.fiveHours?.left, 62.5);
      assert.equal(gemini?.week?.resetsAt, Date.parse(futureWeek));

      clearPlan(AGY_AGENT);
      await refreshAgyPlanUsage(AGY_AGENT, 'claude-opus-5-5');
      const claudeGroup = planUsage(AGY_AGENT);
      assert.equal(claudeGroup?.week?.left, 50);
      assert.equal(claudeGroup?.fiveHours?.left, 25);
    } finally {
      useAgyUsageReader(null);
      clearPlan(AGY_AGENT);
    }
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
        step_type: 'tool',
        tool_name: 'call_mcp_tool',
        tool_info: {
          name: 'call_mcp_tool',
          parameters: {
            ServerName: 'uuli-local',
            ToolName: 'search_memory',
            Arguments: { query: 'plans' }
          }
        }
      }
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'call_mcp_tool',
        tool_info: {
          name: 'call_mcp_tool',
          parameters: {
            ServerName: 'uuli-local',
            ToolName: 'search_memory',
            Arguments: { query: 'plans' }
          },
          output: 'Found 2 lines'
        }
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
    assert.deepEqual(tokenCounts(meta.usage, 'agy', true), {
      tokens: 1645,
      inputTokens: 1600,
      outputTokens: 45,
      cacheReadTokens: 400
    });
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

  test('reports live command output on the active step before a result', () => {
    const updates: unknown[] = [];
    const events: unknown[] = [];
    const adapt = agyStreamAdapter((e) => events.push(e), {
      progress: (id, detail) => updates.push([id, detail])
    });
    for (const output of ['building', 'still building'])
      adapt(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_type: 'run_command',
            step_index: 2,
            state: 'ACTIVE',
            tool_info: { parameters: { CommandLine: 'npm run build' }, output }
          }
        })
      );
    assert.deepEqual(updates.at(-1), [
      'agy-step-2',
      { command: 'npm run build', output: 'still building' }
    ]);
    assert.ok(!JSON.stringify(events).includes('still building'));
  });

  test('adapts agy NDJSON into normalized stream events, context.window and conversation_id', () => {
    const events: Record<string, unknown>[] = [];
    let convId = '';
    const adapt = agyStreamAdapter((e) => events.push(e), {
      onConversationId: (id) => (convId = id)
    });
    for (const line of sampleStream.split('\n')) adapt(line);
    assert.equal(convId, '11111111-2222-4333-8444-555555555555');
    const toolUse = events.find((e) => e.type === 'assistant') as
      { message: { content: { name: string; input: Record<string, unknown> }[] } } | undefined;
    assert.equal(toolUse?.message.content[0].name, 'mcp__uuli-local__search_memory');
    assert.deepEqual(toolUse?.message.content[0].input, { query: 'plans' });
    const toolResult = events.find((e) => e.type === 'user') as
      { message: { content: { content: string }[] } } | undefined;
    assert.equal(toolResult?.message.content[0].content, 'Found 2 lines');
    const ctx = events.findLast((e) => e.type === 'context.window') as
      { used: number; limit: number } | undefined;
    assert.deepEqual(ctx, {
      type: 'context.window',
      used: 1645,
      limit: agyContextLimit('gemini-4-neon-high')
    });
    assert.ok(events.some((e) => e.type === 'result'));
  });

  test('sandboxed chats allow only Uuli MCP tools regardless of composer mode', async () => {
    for (const mode of [undefined, 'ask', 'plan', 'edits', 'approve', 'auto'] as const) {
      const cwd = join(root, 'agy-live-' + mode);
      mkdirSync(cwd, { recursive: true });

      let called = false;
      await agyTurn(
        {
          agent: AGY_AGENT,
          cwd,
          system: 'Sys',
          prompt: 'List tasks',
          pictures: [],
          search: false,
          live: { url: 'http://127.0.0.1:4600/mcp/local', token: 'test-token' },
          mode,
          schema: null,
          ms: 5000
        },
        async ({ args }) => {
          called = true;
          assert.ok(args.includes('--sandbox'));
          assert.ok(!args.includes('--dangerously-skip-permissions'));
          assert.ok(!args.includes('--mode'));
          assert.deepEqual(JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8')), {
            agentMode: 'plan',
            permissions: {
              allow: ['mcp(uuli-local/*)'],
              deny: ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)']
            }
          });
          return { code: 0, stdout: '', stderr: '', timedOut: false };
        }
      );
      assert.ok(called);
    }
  });

  test('a search without live tools grants no MCP exception and keeps URL execution blocked', async () => {
    const cwd = join(root, 'agy-search');
    mkdirSync(cwd, { recursive: true });
    await agyTurn(
      {
        agent: AGY_AGENT,
        cwd,
        system: 'Sys',
        prompt: 'Search',
        pictures: [],
        search: true,
        schema: null,
        ms: 5000
      },
      async ({ args }) => {
        assert.ok(!args.includes('--dangerously-skip-permissions'));
        assert.deepEqual(JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8')), {
          agentMode: 'plan',
          permissions: { allow: [], deny: ['command(*)', 'write_file(*)', 'execute_url(*)'] }
        });
        return { code: 0, stdout: '', stderr: '', timedOut: false };
      }
    );
  });

  for (const mode of ['auto', 'plan', 'ask'] as const)
    test(
      'applies native permissions for ' + mode + ' without writing to the worktree',
      async () => {
        const callDir = join(root, 'agy-native-call-' + mode);
        mkdirSync(callDir, { recursive: true });
        let captured: CliRun | null = null;
        await agyTurn(
          {
            agent: AGY_AGENT,
            cwd: callDir,
            system: 'Sys',
            prompt: 'Check workers',
            mode,
            pictures: [],
            search: false,
            live: { url: 'http://127.0.0.1:4600/mcp/local', token: 'secret-tok' },
            native: {
              trusted: true,
              reviewMode: mode === 'auto' ? undefined : mode,
              folder: join(root, 'fake-worktree'),
              provider: 'agy',
              current: () => true,
              connection: () => true,
              addConnection: () => true,
              review: async () => {},
              command: async () => true
            },
            schema: null,
            model: 'gemini-4-neon',
            effort: 'high',
            ms: 5000
          },
          async (r) => {
            captured = r;
            return { code: 0, stdout: '', stderr: '', timedOut: false };
          }
        );
        assert.ok(captured);
        const ran = captured as CliRun;
        const env = { HOME: callDir, SHELL: '' };
        applyNativeEnvironment(ran, env);
        assert.equal(env.HOME, realpathSync(home));
        assert.equal(env.SHELL, '/bin/zsh');
        const agent = { ...AGY_AGENT, profileDir: agyProfile + '-other' };
        assert.throws(
          () => applyNativeEnvironment({ ...ran, agent }, env),
          /default Antigravity login/
        );
        assert.equal(ran.args[ran.args.indexOf('--mode') + 1], mode === 'auto' ? 'auto' : 'plan');
        assert.equal(ran.args.includes('--dangerously-skip-permissions'), mode === 'auto');
        if (mode !== 'auto') {
          const settings = JSON.parse(readFileSync(join(callDir, 'agy-settings.json'), 'utf8'));
          assert.deepEqual(settings.permissions.allow, ['mcp(uuli-local/*)']);
          assert.deepEqual(settings.permissions.deny, [
            'command(*)',
            'write_file(*)',
            'read_url(*)',
            'execute_url(*)'
          ]);
        }
        const addIdx = ran.args.indexOf('--add-dir');
        assert.ok(addIdx >= 0);
        assert.equal(ran.args[addIdx + 1], callDir);
        assert.ok(existsSync(join(callDir, '.agents', 'mcp_config.json')));
        assert.ok(!ran.args.includes('--sandbox'));
      }
    );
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

  test('Dev uses short Uuli instructions and offers scoped help unless explicitly disabled', async (t) => {
    const { createChat, say } = await import('../src/lib/server/chats.ts');
    const { turnOf } = await import('../src/lib/server/live/turn.ts');
    const { localCatalog } = await import('../src/lib/server/ai/local-catalog.ts');
    const keys = [
      'VITE_UULI_DESKTOP_DEV',
      'UULI_AGY_PROMPT',
      'UULI_DIAGNOSTICS',
      'UULI_APP',
      'UULI_TOKEN_METRICS'
    ];
    const env = new Map(keys.map((key) => [key, process.env[key]]));
    const { useReactor } = await import('@uuli/models');
    useReactor(async () => null);
    t.after(() => {
      useReactor(null);
      for (const [key, value] of env) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      useAgyUsageReader(null);
      useAgyModelLister(null);
    });
    useAgyUsageReader(async () => null);
    useAgyModelLister(async () => null);
    process.env.VITE_UULI_DESKTOP_DEV = 'daily';
    const inputs: string[] = [];
    const results: string[] = [];
    useCliRunner(async (run) => {
      const content = JSON.parse(run.input!).message.content;
      inputs.push(content);
      const config = JSON.parse(readFileSync(join(run.cwd, '.agents', 'mcp_config.json'), 'utf8'));
      const token = config.mcpServers['uuli-local'].headers.Authorization.slice('Bearer '.length);
      const catalog = await localCatalog(turnOf(token)!);
      if (catalog?.spec.tools.some((tool) => tool.name === 'uuli_help')) {
        const res = await catalog.call(
          'uuli_help',
          { topic: 'settings' },
          new AbortController().signal
        );
        results.push(JSON.stringify(res.content));
      }
      if (catalog?.spec.tools.some((tool) => tool.name === 'capability_help')) {
        const res = await catalog.call(
          'capability_help',
          { topics: ['list'] },
          new AbortController().signal
        );
        results.push(JSON.stringify(res.content));
      }
      const stdout = JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: 'Ready' }
      });
      return { code: 0, timedOut: false, stdout, stderr: '' };
    });
    for (const variant of [undefined, 'original', 'help']) {
      if (variant === 'help')
        Object.assign(process.env, {
          UULI_APP: '1',
          UULI_DIAGNOSTICS: '1',
          UULI_TOKEN_METRICS: '1'
        });
      if (variant) process.env.UULI_AGY_PROMPT = variant;
      else delete process.env.UULI_AGY_PROMPT;
      const { id } = await createChat({});
      await say(id, 'Where are settings?');
    }
    assert.equal(inputs.length, 3);
    assert.match(inputs[2], /capability_help/);
    assert.match(inputs[0], /uuli_help/);
    assert.doesNotMatch(inputs[1], /uuli_help/);
    assert.ok(inputs[0].length < 0.7 * inputs[1].length, inputs.map((s) => s.length).join(', '));
    assert.equal(results.length, 2);
    assert.match(results[1], /Uuli v1 list/);
    assert.match(results[0], /Sources & folders/);
  });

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
      model: 'gemini-4-neon',
      effort: 'xhigh',
      schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
      ms: 5000
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.value, { answer: 'Ready' });
    assert.equal(res.tokens, 120);
    assert.ok(seen);
    const ran = seen as CliRun;
    assert.equal(ran.cli, 'agy');
    assert.ok(!ran.args.includes('-p'), 'must not pass -p (it consumes the next flag as prompt)');
    assert.equal(ran.args[0], '--input-format');
    assert.equal(ran.args[1], 'stream-json');
    assert.ok(ran.args.includes('--output-format'));
    assert.ok(ran.args.includes('--sandbox'));
    assert.ok(ran.args.includes('--no-server'));
    assert.ok(ran.args.includes('--disable-slash-commands'));
    assert.ok(!ran.args.includes('--dangerously-skip-permissions'));
    const modelIdx = ran.args.indexOf('--model');
    assert.equal(ran.args[modelIdx + 1], 'gemini-4-neon-xhigh');
    assert.ok(!ran.args.includes('--effort'), 'suffixed variant already encodes effort');
    const stdinMsg = JSON.parse(ran.input.trim());
    assert.equal(stdinMsg.event, 'user');
    assert.match(stdinMsg.message.content, /You are Uuli\./);
    assert.match(stdinMsg.message.content, /Say ready\./);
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
      assert.ok(!run.args.includes('--dangerously-skip-permissions'));
      assert.ok(!run.args.includes('--mode'));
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
            step_type: 'tool',
            tool_name: 'call_mcp_tool',
            tool_info: {
              name: 'call_mcp_tool',
              parameters: { ServerName: 'uuli-local', ToolName: 'list_items', Arguments: {} },
              output: '1 task'
            }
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

  test('only an untouched Antigravity worker gets one fresh request after silence', async (t) => {
    const { workers } = await import('../src/lib/server/workflows/active.ts');
    const { track, trackedWorker } = await import('./workflow-fixture.ts');
    const mem = await memory();
    const parent = crypto.randomUUID(),
      chat = crypto.randomUUID();
    await mem.db.query("insert into chats(id,title) values($1,'Parent'),($2,'Worker')", [
      parent,
      chat
    ]);
    const ids = await track(mem.db, {
      parent,
      child: chat,
      batch: crypto.randomUUID(),
      target: { cli: 'agy', profileId: 'fixture', mode: 'plan' },
      title: 'Count',
      brief: 'Count rows',
      isolated: false
    });
    const worker = await trackedWorker(mem.db, ids);
    useAgyUsageReader(async () => null);
    t.after(() => {
      workers.delete(chat);
      useAgyUsageReader(null);
      clearPlan(AGY_AGENT);
    });
    for (const kind of [
      'success',
      'twice',
      'stream',
      'write',
      'read',
      'pending',
      'stop',
      'partial',
      'quota',
      'foreground'
    ]) {
      clearPlan(AGY_AGENT);
      if (kind === 'foreground') workers.delete(chat);
      else workers.set(chat, worker);
      const signal = new AbortController();
      const live = openTurn({
        chat,
        mode: 'plan',
        signal: signal.signal,
        agent: AGY_AGENT,
        access: await mem.getSetting<AccessChoice>('access'),
        firstLine: 1,
        now: new Date()
      })!;
      const runs: CliRun[] = [];
      useCliRunner(async (run) => {
        runs.push(run);
        assert.equal(run.turnTime?.idleLimitMs, kind === 'foreground' ? undefined : 360000, kind);
        if (kind === 'pending') live.calls++;
        if (kind === 'stop') signal.abort();
        const lines = [
          { event: 'init', conversation_id: crypto.randomUUID() },
          ...(kind === 'write' || kind === 'read'
            ? [
                {
                  event: 'step_update',
                  step_update: {
                    step_type: kind === 'write' ? 'write_file' : 'read_file',
                    state: 'DONE',
                    step_index: 1
                  }
                }
              ]
            : []),
          ...(kind === 'partial'
            ? [
                {
                  event: 'step_update',
                  step_update: { step_type: 'agent_response', text_delta: 'Starting' }
                }
              ]
            : []),
          ...(kind === 'stream' && runs.length === 1
            ? [{ event: 'error', error: 'stream idle timeout' }]
            : []),
          ...(runs.length === 2 && kind !== 'twice'
            ? [{ event: 'result', result: { status: 'SUCCESS', response: 'Recovered' } }]
            : [])
        ].map((e) => JSON.stringify(e));
        for (const line of lines) run.onLine?.(line);
        return {
          code: kind === 'stream' && runs.length === 1 ? 1 : 0,
          timedOut: kind !== 'stream' && (runs.length === 1 || kind === 'twice'),
          stdout: lines.join('\n'),
          stderr: kind === 'quota' ? 'rate limit exceeded' : ''
        };
      });
      const gate = await openGate('chat');
      const sealed = await gate.seal({ system: ['You are Uuli.'], prompt: ['Count the rows'] });
      const before = (await mem.egress({ limit: 100 })).length;
      const answer = await callAi<string>({
        agent: AGY_AGENT,
        system: sealed.system,
        prompt: sealed.prompt,
        signal: signal.signal,
        permit: { chat, scope: 'chat:' + chat, where: 'A chat' },
        live,
        ms: 5000
      });
      const retry = ['success', 'twice', 'stream', 'read'].includes(kind);
      assert.equal(runs.length, retry ? 2 : 1, kind);
      assert.equal((await mem.egress({ limit: 100 })).length - before, runs.length);
      assert.equal(answer.ok, retry && kind !== 'twice', kind);
      if (retry) {
        assert.notEqual(runs[0].cwd, runs[1].cwd);
        assert.notEqual(runs[0].turnTime, runs[1].turnTime);
        assert.ok(!runs[1].args.includes('--conversation'));
      }
    }
  });

  test('a blocked read resumes the same conversation once, without replaying the task', async () => {
    const id = '12345678-1234-4567-8567-123456789012';
    for (const kind of [
      'success',
      'blocked',
      'text',
      'write',
      'pending',
      'expired',
      'auto',
      'no id',
      'stopped',
      'empty'
    ] as const) {
      const chat = 'test-' + kind;
      const controller = new AbortController();
      let current = true,
        finished = 0;
      const mode = kind === 'auto' ? 'auto' : 'ask';
      const live = openTurn({
        chat,
        mode,
        signal: controller.signal,
        agent: AGY_AGENT,
        access: (await (await memory()).getSetting<AccessChoice>('access')) ?? null,
        firstLine: 1,
        now: new Date()
      });
      assert.ok(live);
      const runs: CliRun[] = [];
      const accepted: string[] = [];
      live.native = {
        trusted: true,
        provider: 'agy',
        reviewMode: mode === 'ask' ? mode : undefined,
        folder: home,
        current: () => current,
        connection: () => false,
        addConnection: () => false,
        review: async () => {},
        command: async () => false,
        thread: {
          prompt: 'Original request',
          accept: (id) => accepted.push(id),
          finish: async () => {
            finished++;
          }
        }
      };
      useCliRunner(async (run) => {
        runs.push(run);
        const lines = [
          { event: 'init', conversation_id: kind === 'no id' ? undefined : id },
          ...(kind === 'text'
            ? [
                {
                  event: 'step_update',
                  step_update: { step_type: 'agent_response', text_delta: 'Already speaking' }
                }
              ]
            : []),
          ...(kind === 'write'
            ? [
                {
                  event: 'step_update',
                  step_update: { step_type: 'write_file', step_index: 4, state: 'DONE' }
                }
              ]
            : []),
          ...(runs.length === 1 || kind === 'blocked'
            ? [
                {
                  event: 'step_update',
                  step_update: {
                    step_type: 'read_file',
                    state: 'ERROR',
                    step_index: 1,
                    error: 'permission check failed for read_file'
                  }
                }
              ]
            : []),
          {
            event: 'result',
            result: {
              status: runs.length === 1 || kind === 'blocked' ? 'CANCELED' : 'SUCCESS',
              response: runs.length === 2 && kind === 'success' ? 'Recovered' : '',
              usage: { input_tokens: 40, output_tokens: 2 }
            }
          }
        ].map((e) => JSON.stringify(e));
        for (const line of lines) run.onLine?.(line);
        if (kind === 'pending') live.setupBlocked = true;
        if (kind === 'expired') current = false;
        if (kind === 'stopped') controller.abort();
        return { code: 0, stdout: lines.join('\n'), stderr: '', timedOut: false };
      });
      const gate = await openGate('chat');
      const sealed = await gate.seal({ system: ['You are Uuli.'], prompt: ['Original request'] });
      const res = await callAi<string>({
        agent: AGY_AGENT,
        system: sealed.system,
        prompt: sealed.prompt,
        signal: controller.signal,
        permit: { chat, scope: 'chat:' + chat, where: 'A chat' },
        live,
        ms: 5000
      });
      const resumed = ['success', 'blocked', 'empty'].includes(kind);
      assert.equal(runs.length, resumed ? 2 : 1, kind);
      assert.equal(res.ok, kind === 'success', kind);
      if (resumed) {
        const second = runs[1];
        assert.equal(second.args[second.args.indexOf('--conversation') + 1], id);
        assert.ok(!second.args.includes('--dangerously-skip-permissions'));
        assert.match(String(second.input), /uuli-local read tools/);
        assert.doesNotMatch(String(second.input), /Original request/);
        assert.equal(accepted.at(-1), id);
        assert.equal(finished, 1, kind);
        if (res.ok) {
          assert.equal(res.value, 'Recovered');
          assert.equal(res.tokens, 84);
        } else assert.equal(res.why, kind === 'blocked' ? 'permission_denied' : 'unreadable');
      } else assert.equal(finished, 0, kind);
    }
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
      stdout: JSON.stringify({
        event: 'result',
        result: { status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded' }
      }),
      stderr: '',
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

test('streaming input drains every accepted follow-up before closing stdin', async () => {
  const { PassThrough } = await import('node:stream');
  const { agyInput } = await import('../src/lib/server/ai/antigravity.ts');
  const stdin = new PassThrough();
  let send: import('../src/lib/server/ai/steering.ts').Steer | undefined;
  const feed = agyInput((fn) => (send = fn))(stdin);
  assert.ok(send);
  assert.equal(await send('Use the second option'), 'sent');
  assert.deepEqual(JSON.parse(stdin.read().toString()), {
    event: 'user',
    message: { content: 'Use the second option' }
  });
  feed.line(JSON.stringify({ event: 'result' }));
  assert.ok(stdin.writable);
  feed.line(JSON.stringify({ event: 'result' }));
  assert.equal(stdin.writable, false);
  assert.equal(send, undefined);
});

test('queued follow-ups count all work and return the final response', () => {
  const result = (response: string, tokens: number) =>
    JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        response,
        usage: { output_tokens: tokens },
        num_turns: 1,
        duration_seconds: 2
      }
    });
  const meta = agyResultMeta([result('first', 2), result('second', 3)].join('\n'));
  assert.equal(meta.response, 'second');
  assert.equal(meta.usage?.output_tokens, 5);
  assert.equal(meta.numTurns, 2);
  assert.equal(meta.durationMs, 4000);
});

test('only completed peer results recover Markdown without a JSON envelope', () => {
  const result = (response: string, status = 'DONE') =>
    JSON.stringify({ event: 'result', result: { status, response } });
  const markdown = '**Plant in spring**';
  for (const status of ['SUCCESS', 'DONE']) {
    const output = result(markdown, status);
    assert.deepEqual(agyAnswer(output, true, true), { ok: true, value: { answer: markdown } });
    assert.equal(agyAnswer(output, true).ok, false);
  }
  for (const output of [
    result(markdown, 'FAILED'),
    result(markdown, 'CANCELED'),
    result('{"answer":"partial'),
    result('')
  ])
    assert.equal(agyAnswer(output, true, true).ok, false);
});

test('permission aborts close sibling steps and never become empty successes', () => {
  for (const state of ['CANCELED', 'CANCELLED']) {
    for (const location of [
      { error: { message: 'permission check failed for read_file' } },
      { tool_info: { output: 'user denied permission for read_file' } },
      { output: 'permission check failed' }
    ]) {
      const lines = [
        { event: 'init', conversation_id: 'test' },
        {
          event: 'step_update',
          step_update: { step_type: 'read_file', step_index: 1, state: 'ERROR', ...location }
        },
        { event: 'step_update', step_update: { step_type: 'list_dir', step_index: 2, state } },
        { event: 'result', result: { status: 'SUCCESS', response: '' } }
      ].map((e) => JSON.stringify(e));
      const output = lines.join('\n');
      const meta = agyResultMeta(output);
      assert.equal(meta.permissionDenied, true);
      assert.equal(meta.canceled, true);
      assert.deepEqual(agyAnswer(output, false), { ok: false, why: 'permission_denied' });
      const events: Record<string, unknown>[] = [];
      const adapter = agyStreamAdapter((e) => events.push(e), { structured: false });
      lines.forEach(adapter);
      const results = events.filter((e) => e.type === 'user');
      assert.equal(results.length, 2);
      assert.match(JSON.stringify(results[1]), /"is_error":true/);
    }
    assert.deepEqual(
      agyAnswer(
        JSON.stringify({ event: 'result', result: { status: state, response: 'partial' } }),
        false
      ),
      { ok: false, why: 'canceled' }
    );
  }
  for (const status of ['FAILED', 'ERROR', 'SUCCESS']) {
    const out = JSON.stringify({ event: 'result', result: { status, response: '  ' } });
    assert.deepEqual(agyAnswer(out, false), {
      ok: false,
      why: status === 'SUCCESS' ? 'unreadable' : 'failed'
    });
  }
});

test('thinking and retry events show progress without exposing reasoning or error text', async (t) => {
  const { TurnTime } = await import('../src/lib/server/ai/turn-time.ts');
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const { withHistory } = await import('../src/lib/server/diagnostics.ts');
  const { openHistory } = await import('../src/lib/server/diagnostic-store.ts');
  const db = openHistory(join(root, 'agy-stream'));
  t.after(() => db.close());
  const events: Record<string, unknown>[] = [];
  const progress = new AnswerProgress('question', []);
  progress.asking('agy', false);
  let now = 0;
  const time = new TurnTime(() => now);
  time.start();
  const adapt = agyStreamAdapter((e) => {
    events.push(e);
    time.event(e);
    progress.line(e);
  });
  const step = (value: unknown) =>
    adapt(JSON.stringify({ event: 'step_update', step_update: value }));
  const secret = 'DO_NOT_SHOW';
  withHistory(db, () => {
    step({ step_index: 1, step_type: 'thought', thought_delta: secret });
    now = 60000;
    step({ step_index: 1, step_type: 'thought', thinking_delta: secret });
    assert.equal(progress.view().steps.at(-1)?.text, 'Thinking it over');
    assert.equal(JSON.stringify(events).match(/content_block_start/g)?.length, 1);
    assert.equal(JSON.stringify(events).match(/thinking_delta/g)?.length, 2);
    now += 12;
    adapt(
      JSON.stringify({
        event: 'error',
        error: 'API error (attempt 1): stream idle timeout ' + secret
      })
    );
    assert.match(progress.view().steps.at(-1)!.text, /timed out, retrying/);
    time.stop();
    assert.deepEqual(time.metrics(), { idleMs: 12, lastActivity: 'output' });
    step({ step_index: 1, step_type: 'thought', thinking_delta: secret });
    assert.equal(progress.view().steps.at(-1)?.text, 'Thinking it over');
    step({ step_type: 'error_message', step_index: 2, text_delta: secret });
    step({ step_type: 'agent_response', step_index: 3, error: secret, state: 'ERROR' });
    adapt(JSON.stringify({ event: 'error_message', error_message: secret }));
    assert.match(progress.view().steps.at(-1)!.text, /stream error/);
  });
  const rows = db.read(0);
  assert.equal(rows.filter((r) => r.event === 'provider.failure').length, 4);
  assert.ok(rows.some((r) => r.event === 'provider.retries'));
  assert.ok(!JSON.stringify([events, progress.finish(), rows]).includes(secret));
});

test('sandboxed startups release on init or early exit without serializing the turn', async (t) => {
  const { withHistory } = await import('../src/lib/server/diagnostics.ts');
  const { openHistory } = await import('../src/lib/server/diagnostic-store.ts');
  const db = openHistory(join(root, 'agy-start'));
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const launches: CliRun[] = [];
  const finish = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  const launch = (name: string) => {
    const cwd = join(root, name);
    mkdirSync(cwd);
    return withHistory(db, () =>
      agyTurn(
        {
          agent: AGY_AGENT,
          cwd,
          system: 'test',
          prompt: 'ready',
          pictures: [],
          search: false,
          schema: null,
          ms: 5000
        },
        async (run) => {
          launches.push(run);
          if (name === 'first') await finish.promise;
          if (name === 'second') throw Error('fixture failed');
          if (name === 'stale') await stale.promise;
          return { code: 0, timedOut: false, stdout: '', stderr: '' };
        }
      )
    );
  };
  const first = launch('first');
  const second = assert.rejects(launch('second'), /fixture failed/);
  const third = launch('third');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(launches.length, 1);
  withHistory(db, () => launches[0].onLine?.('{"event":"init"}'));
  await Promise.all([second, third]);
  assert.equal(launches.length, 3);
  finish.resolve();
  await first;
  const blocked = launch('stale');
  const queued = launch('queued');
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2999);
  assert.equal(launches.length, 4);
  t.mock.timers.tick(1);
  await queued;
  assert.equal(launches.length, 5);
  stale.resolve();
  await blocked;
  assert.equal(db.read(0).filter((r) => r.event === 'agy.startup').length, 1);
});
