import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('ollama');
const home = process.env.HOME!;
const ollamaProfile = join(home, '.ollama');
mkdirSync(join(ollamaProfile, 'models'), { recursive: true });
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { defaultProfileDir, profileLabelFor, detectAgents } = await import('@uuli/funnel');
const { findProfiles } = await import('../../../packages/funnel/src/agents-detect.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { toLabel } = await import('../src/lib/server/ai/purposes.ts');
const { providerDrivers } = await import('../src/lib/server/ai/provider-driver.ts');
const { assertLoopbackUrl, NonLoopbackError } = await import('../src/lib/server/ai/local-http.ts');
const { OLLAMA_MAX_CTX, listOllamaModels, ollamaReady, useOllamaTransport } =
  await import('../src/lib/server/ai/ollama.ts');
const { useLmStudioTransport, lmStudioReady } = await import('../src/lib/server/ai/lmstudio.ts');
const { localTurn } = await import('../src/lib/server/ai/ollama.ts');
const { localCatalog } = await import('../src/lib/server/ai/local-catalog.ts');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
const { isCloudProvider, isLocalProvider } = await import('../src/lib/server/gate/provider.ts');

const OLLAMA_AGENT: AgentChoice = { cli: 'ollama', profileDir: ollamaProfile };

function ndjsonResponse(chunks: Record<string, unknown>[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(JSON.stringify(chunk) + '\n'));
      }
      controller.close();
    }
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' }
  });
}

describe('Local HTTP loopback enforcement and Ollama discovery', () => {
  after(() => {
    useOllamaTransport(null);
    useLmStudioTransport(null);
  });

  test('assertLoopbackUrl allows only loopback HTTP URLs without credentials', () => {
    assert.equal(assertLoopbackUrl('http://127.0.0.1:11434/api/tags').hostname, '127.0.0.1');
    assert.equal(assertLoopbackUrl('http://localhost:11434/api/chat').hostname, 'localhost');
    assert.throws(() => assertLoopbackUrl('https://127.0.0.1:11434/api/tags'), NonLoopbackError);
    assert.throws(() => assertLoopbackUrl('http://192.168.1.5:11434/api/tags'), NonLoopbackError);
    assert.throws(() => assertLoopbackUrl('http://example.com/api/tags'), NonLoopbackError);
    assert.throws(
      () => assertLoopbackUrl('http://user:pass@127.0.0.1:11434/api/tags'),
      NonLoopbackError
    );
  });

  test('detects ~/.ollama profile and classifies ollama as local provider', async () => {
    assert.equal(defaultProfileDir(home, 'ollama'), ollamaProfile);
    assert.equal(profileLabelFor(OLLAMA_AGENT, home), 'Local');
    assert.deepEqual(await findProfiles(home, 'ollama'), [ollamaProfile]);
    assert.equal(isLocalProvider('ollama'), true);
    assert.equal(isCloudProvider('ollama'), false);
    assert.equal(toLabel('ollama', null), 'Local · Ollama (on device)');
  });

  test('filters out embedding-only models and reads context length from tags and /api/show', async () => {
    const showRequests: string[] = [];
    useOllamaTransport(async (url, init) => {
      if (url.endsWith('/api/tags')) {
        return Response.json({
          models: [
            {
              name: 'nomic-embed-text:latest',
              details: { family: 'nomic-bert', parameter_size: '137M', context_length: 2048 },
              capabilities: ['embedding']
            },
            {
              name: 'gpt-oss:20b',
              details: { family: 'gptoss', parameter_size: '20.9B', context_length: 131072 },
              capabilities: ['completion', 'tools', 'thinking']
            },
            {
              name: 'llama3.2:latest',
              details: { family: 'llama', parameter_size: '3.2B' }
            },
            {
              name: 'mxbai-embed-large:latest',
              details: { family: 'bert', parameter_size: '335M' }
            }
          ]
        });
      }
      if (url.endsWith('/api/show')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { model: string };
        showRequests.push(parsed.model);
        if (parsed.model === 'llama3.2:latest') {
          return Response.json({
            model_info: { 'llama.context_length': 32768 },
            capabilities: ['completion', 'tools']
          });
        }
        return Response.json({
          model_info: { 'bert.context_length': 512 },
          capabilities: ['embedding']
        });
      }
      return new Response('not found', { status: 404 });
    });

    const models = await listOllamaModels({ fresh: true });
    assert.deepEqual(
      models.map((m) => m.id),
      ['gpt-oss:20b', 'llama3.2:latest']
    );
    assert.equal(models[0].contextLength, OLLAMA_MAX_CTX);
    assert.equal(models[0].supportsThinking, true);
    assert.equal(models[0].supportsTools, true);
    assert.equal(models[1].contextLength, 32768);
    assert.equal(models[1].label, 'llama3.2 (3.2B)');
    assert.deepEqual(showRequests, ['llama3.2:latest', 'mxbai-embed-large:latest']);

    const discovered = await providerDrivers.ollama.discoverModels({ profileDir: ollamaProfile });
    assert.equal(discovered.inherited.model, 'gpt-oss:20b');
    assert.deepEqual(
      discovered.models.map((m) => m.id),
      ['gpt-oss:20b', 'llama3.2:latest']
    );
  });

  test('ollamaReady reports unreachable and embedding-only states cleanly', async () => {
    useOllamaTransport(async () => {
      throw new Error('ECONNREFUSED');
    });
    const down = await ollamaReady();
    assert.equal(down.ok, false);
    assert.equal(down.reachable, false);
    assert.match(down.message ?? '', /Start Ollama/);

    useOllamaTransport(async (url) => {
      if (url.endsWith('/api/tags')) {
        return Response.json({
          models: [{ name: 'nomic-embed-text:latest', capabilities: ['embedding'] }]
        });
      }
      return new Response('not found', { status: 404 });
    });
    const noChat = await ollamaReady();
    assert.equal(noChat.ok, false);
    assert.equal(noChat.reachable, true);
    assert.equal(noChat.models, 0);
  });
});

describe('callAi integration with local Ollama', () => {
  before(emptyMemory);
  beforeEach(async () => {
    const mem = await memory();
    await mem.db.query('delete from egress');
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      agent: OLLAMA_AGENT,
      aiReadsText: true,
      liveReads: true
    } satisfies AccessChoice);
  });
  after(() => {
    useOllamaTransport(null);
    useLmStudioTransport(null);
  });

  test('turning off memory stops background calls, even when sealed before the change', async () => {
    const mem = await memory();
    const request = { system: ['Suggest.'], prompt: ['Orchard notes'] };
    const ready = await (await openGate('ideas')).seal(request);
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      aiReadsText: false,
      agent: OLLAMA_AGENT
    } satisfies AccessChoice);
    const paused = await (await openGate('ideas')).seal(request);
    let requests = 0;
    useOllamaTransport(async () => {
      requests++;
      return new Response('unexpected', { status: 500 });
    });
    for (const sealed of [ready, paused]) {
      const result = await callAi({
        ...sealed,
        agent: OLLAMA_AGENT,
        schema: { type: 'object' },
        ms: 500
      });
      assert.deepEqual(result, { ok: false, why: 'failed', ledgerId: null });
    }
    assert.equal(requests, 0);
    assert.deepEqual(await mem.egress({ limit: 1 }), []);
  });

  test('sets explicit options.num_ctx and structured format on non-tool calls, even in Private Mode', async () => {
    const mem = await memory();
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      agent: OLLAMA_AGENT,
      privateMode: true
    } satisfies AccessChoice);

    const chatPayloads: Record<string, unknown>[] = [];
    useOllamaTransport(async (url, init) => {
      if (url.endsWith('/api/tags')) {
        return Response.json({
          models: [
            {
              name: 'gpt-oss:20b',
              details: { context_length: 131072 },
              capabilities: ['completion', 'tools']
            }
          ]
        });
      }
      if (url.endsWith('/api/chat')) {
        chatPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return ndjsonResponse([
          { message: { role: 'assistant', content: '{"ok":' }, done: false },
          {
            message: { role: 'assistant', content: 'true}' },
            done: true,
            prompt_eval_count: 140,
            eval_count: 12
          }
        ]);
      }
      return new Response('not found', { status: 404 });
    });

    const schema = {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: ['ok']
    };
    const gate = await openGate('sort');
    const sealed = await gate.seal({ system: ['Classify.'], prompt: ['Ping'] });
    const res = await callAi<{ ok: boolean }>({
      agent: OLLAMA_AGENT,
      model: 'gpt-oss:20b',
      system: sealed.system,
      prompt: sealed.prompt,
      schema,
      ms: 5000
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.value, { ok: true });
    assert.equal(res.tokens, 152);
    assert.equal(chatPayloads.length, 1);
    assert.deepEqual(chatPayloads[0].options, { num_ctx: OLLAMA_MAX_CTX });
    assert.deepEqual(chatPayloads[0].format, schema);

    const rows = await mem.egress({ limit: 5 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].to, 'ollama');
    assert.equal(rows[0].tokens, 152);
  });

  test('executes Uuli localCatalog tool-calling loop and falls back cleanly on prose chat answer', async () => {
    const chatPayloads: Record<string, unknown>[] = [];
    let round = 0;
    useOllamaTransport(async (url, init) => {
      if (url.endsWith('/api/tags')) {
        return Response.json({
          models: [
            {
              name: 'gpt-oss:20b',
              details: { context_length: 65536 },
              capabilities: ['completion', 'tools', 'thinking']
            }
          ]
        });
      }
      if (url.endsWith('/api/chat')) {
        round++;
        const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        chatPayloads.push(payload);
        if (round === 1) {
          return ndjsonResponse([
            {
              message: {
                role: 'assistant',
                thinking: 'Checking the open list first.',
                content: '',
                tool_calls: [{ id: 'tc-1', function: { name: 'list_items', arguments: {} } }]
              },
              done: true,
              prompt_eval_count: 200,
              eval_count: 25
            }
          ]);
        }
        return ndjsonResponse([
          { message: { role: 'assistant', content: 'Your list is ' }, done: false },
          {
            message: { role: 'assistant', content: 'all clear right now.' },
            done: true,
            prompt_eval_count: 260,
            eval_count: 15
          }
        ]);
      }
      return new Response('not found', { status: 404 });
    });

    const access: AccessChoice = {
      sources: {},
      folders: [],
      agent: OLLAMA_AGENT,
      aiReadsText: true,
      liveReads: false
    };
    const live = openTurn({
      agent: OLLAMA_AGENT,
      access,
      firstLine: 1,
      now: new Date(),
      signal: new AbortController().signal,
      list: {
        chat: 'c-ollama-1',
        line: null,
        own: { text: 'What is on my list?', sentences: ['What is on my list?'], quoted: [] },
        done: [],
        rules: []
      }
    });
    assert.ok(live, 'opened live turn with list tools');

    const streamed: Record<string, unknown>[] = [];
    const gate = await openGate('chat');
    const sealed = await gate.seal({ system: ['You are Uuli.'], prompt: ['What is on my list?'] });
    const res = await callAi<{ answer: string; sources: number[] }>({
      agent: OLLAMA_AGENT,
      model: 'gpt-oss:20b',
      system: sealed.system,
      prompt: sealed.prompt,
      live,
      schema: {
        type: 'object',
        properties: {
          answer: { type: 'string' },
          sources: { type: 'array', items: { type: 'integer' } }
        },
        required: ['answer']
      },
      onLine: (ev) => streamed.push(ev),
      ms: 5000
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.value, { answer: 'Your list is all clear right now.', sources: [] });
    assert.equal(res.tokens, 500);
    assert.deepEqual(res.toolsUsed, [{ server: 'uuli-local', tool: 'list_items', n: 1, done: 1 }]);
    assert.equal(chatPayloads.length, 2);
    assert.equal(chatPayloads[0].format, undefined, 'must not pass strict JSON format with tools');
    assert.ok(Array.isArray(chatPayloads[0].tools) && chatPayloads[0].tools.length > 0);
    const secondMsgs = chatPayloads[1].messages as { role: string; tool_name?: string }[];
    assert.ok(secondMsgs.some((m) => m.role === 'tool' && m.tool_name === 'list_items'));
    assert.ok(streamed.some((e) => e.type === 'assistant'));
    assert.ok(streamed.some((e) => e.type === 'user'));
  });

  function listTurn(agent: AgentChoice) {
    const live = openTurn({
      agent,
      access: { sources: {}, folders: [], agent, aiReadsText: true, liveReads: false },
      firstLine: 1,
      now: new Date(),
      signal: new AbortController().signal,
      list: {
        chat: 'local-chat',
        line: null,
        own: { text: 'List items', sentences: ['List items'], quoted: [] },
        done: [],
        rules: []
      }
    });
    assert.ok(live);
    return live;
  }
  const base = { system: 'Help', prompt: 'List items', pictures: [], schema: null, ms: 10000 };
  const tags = {
    models: [
      { name: 'qwen', capabilities: ['completion', 'tools'], details: { context_length: 8192 } }
    ]
  };
  function scriptToolCalls(
    provider: 'ollama' | 'lmstudio',
    calls: { name: string; arguments: object }[]
  ) {
    const bodies: {
      tools: {
        function: {
          name: string;
          description: string;
          parameters: { properties: Record<string, { description: string }> };
        };
      }[];
      messages: { content: string; tool_call_id?: string }[];
    }[] = [];
    const transport: import('../src/lib/server/ai/local-http.ts').LocalHttpTransport = async (
      url,
      init
    ) => {
      if (url.endsWith('/api/tags')) return Response.json(tags);
      if (url.endsWith('/api/v1/models'))
        return Response.json({ models: [{ type: 'llm', key: 'local-chat' }] });
      bodies.push(JSON.parse(String(init?.body)));
      const fn = calls[bodies.length - 1];
      const message = fn
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'id' + bodies.length,
                function: { name: fn.name, arguments: JSON.stringify(fn.arguments) }
              }
            ]
          }
        : { content: 'Finished' };
      if (provider === 'ollama') return ndjsonResponse([{ done: true, message }]);
      return new Response(
        'data: ' +
          JSON.stringify({
            choices: [{ delta: message, finish_reason: fn ? 'tool_calls' : 'stop' }]
          }) +
          '\n\ndata: [DONE]\n\n'
      );
    };
    if (provider === 'ollama') useOllamaTransport(transport);
    else useLmStudioTransport(transport);
    return bodies;
  }
  for (const provider of ['ollama', 'lmstudio'] as const)
    test(
      provider + ' loads only requested schemas and recovers after a repeated failure',
      async () => {
        const live = listTurn({ cli: provider });
        const calls = [
          { name: 'load_uuli_tools', arguments: { query: 'write_file' } },
          { name: 'load_uuli_tools', arguments: { query: 'write_file' } },
          { name: 'load_uuli_tools', arguments: { query: 'listItems, add_item' } },
          { name: 'list_items', arguments: {} }
        ];
        const bodies = scriptToolCalls(provider, calls);
        const out = await localTurn({ ...base, provider, live });
        closeTurn(live);
        assert.ok(out.ok);
        assert.equal(bodies.length, 5);
        const names = bodies.map((b) => b.tools.map((t) => t.function.name));
        assert.ok(names[0].includes('load_uuli_tools'));
        assert.match(
          bodies[0].tools.find((t) => t.function.name === 'load_uuli_tools')!.function.description,
          /list_items/
        );
        assert.ok(!names[0].includes('list_items'));
        assert.deepEqual(names[2], names[0]);
        assert.match(bodies[2].messages.at(-1)!.content, /connection_tools.*change the arguments/);
        assert.deepEqual(names[3], [...names[0], 'list_items', 'add_item']);
        const add = bodies[3].tools.find((t) => t.function.name === 'add_item')!;
        const { because, due } = add.function.parameters.properties;
        assert.match(because.description, /Copy the user's own unquoted words this turn.*exactly/);
        assert.match(due.description, /2026-12-10T11:30/);
        assert.doesNotMatch(JSON.stringify(bodies[3].tools), /write_file|\$schema/);
        if (provider === 'lmstudio') assert.equal(bodies[3].messages.at(-1)?.tool_call_id, 'id3');
        assert.equal(out.toolsUsed?.find((t) => t.tool === 'list_items')?.done, 1);
      }
    );
  test('a request for an eager tool adds no unrelated tools or duplicate schemas', async (t) => {
    const live = openTurn({
      agent: OLLAMA_AGENT,
      access: { sources: {}, folders: [], aiReadsText: true, liveReads: true, agent: OLLAMA_AGENT },
      firstLine: 1,
      now: new Date()
    })!;
    t.after(() => closeTurn(live));
    const names: string[][] = [];
    useOllamaTransport(async (url, init) => {
      if (url.endsWith('/api/tags')) return Response.json(tags);
      const body = JSON.parse(String(init?.body));
      names.push(body.tools.map((tool: { function: { name: string } }) => tool.function.name));
      const fn = { name: 'load_uuli_tools', arguments: { query: 'read a file' } };
      return ndjsonResponse([
        {
          done: true,
          message: names.length === 1 ? { tool_calls: [{ function: fn }] } : { content: 'done' }
        }
      ]);
    });
    const out = await localTurn({ ...base, provider: 'ollama', live });
    assert.ok(out.ok);
    assert.ok(names[0].includes('read_file'));
    assert.equal(out.toolsUsed?.find((t) => t.tool === 'load_uuli_tools')?.done, 1);
    assert.deepEqual(names[1], names[0]);
  });

  test('a real fix permits retrying a read but never a declined or uncertain write', async (t) => {
    const live = listTurn(OLLAMA_AGENT);
    t.after(() => closeTurn(live));
    const { directory } = await import('#lib/connections.ts');
    live.connections = [
      {
        ...directory[0],
        slug: 'issues',
        id: 'issues',
        folder: 'work',
        status: 'connected',
        updated_at: '1',
        access: 'write',
        tools: [
          {
            name: 'get',
            description: '',
            inputSchema: {},
            access: 'write',
            accessOverride: 'read'
          },
          {
            name: 'save',
            description: '',
            inputSchema: {},
            access: 'read',
            accessOverride: 'write'
          }
        ]
      }
    ];
    const server = await import('../src/lib/server/live/server.ts');
    let fixed = false;
    const ran: string[] = [];
    t.mock.module('../src/lib/server/live/server.ts', {
      exports: {
        ...server,
        handleLocalMcp: async (req: Request) => {
          const { method, params } = await req.clone().json();
          if (method === 'tools/list') return server.handleLocalMcp(req);
          const name = params.name === 'connection_call' ? params.arguments.tool : params.name;
          ran.push(name);
          if (name === 'change_item') fixed = true;
          if (['list_items', 'get', 'save'].includes(name) && !fixed)
            throw Error('Lost the response');
          const error =
            name === 'add_item'
              ? 'Change declined'
              : name === 'merge_items'
                ? 'outcome unknown'
                : '';
          return Response.json({
            result: { isError: !!error, content: [{ type: 'text', text: error || 'done' }] }
          });
        }
      }
    });
    const calls = [
      'list_items',
      'get',
      'save',
      'add_item',
      'merge_items',
      'change_item',
      'add_item',
      'merge_items',
      'save',
      'get',
      'list_items'
    ];
    useOllamaTransport(async (url) => {
      if (url.endsWith('/api/tags')) return Response.json(tags);
      const name = calls.shift();
      const fn =
        name === 'save' || name === 'get'
          ? { name: 'connection_call', arguments: { connection: 'issues', tool: name } }
          : { name, arguments: {} };
      return ndjsonResponse([
        {
          done: true,
          message: name ? { tool_calls: [{ function: fn }] } : { content: 'done' }
        }
      ]);
    });
    const out = await localTurn({ ...base, provider: 'ollama', live });
    assert.ok(out.ok);
    assert.deepEqual(ran, [
      'list_items',
      'get',
      'save',
      'add_item',
      'merge_items',
      'change_item',
      'get',
      'list_items'
    ]);
    assert.equal(out.toolsUsed?.find((t) => t.tool === 'list_items')?.done, 1);
  });

  for (const provider of ['ollama', 'lmstudio'] as const)
    test(
      provider + ' retries preview and folder actions only when safe after progress',
      async (t) => {
        const tools = ['dev_server', 'folder_settings'].map((name) => ({
          name,
          inputSchema: { type: 'object', properties: { action: { type: 'string' } } }
        }));
        const ran: string[] = [];
        let failure: { text: string; precondition?: boolean };
        t.mock.module('../src/lib/server/live/server.ts', {
          exports: {
            handleLocalMcp: async (req: Request) => {
              const { method, params } = await req.json();
              if (method === 'tools/list') return Response.json({ result: { tools } });
              ran.push(params.arguments.action);
              const first = ran.length === 1;
              if (first && !failure.text) throw Error('Lost the response');
              return Response.json({
                result: {
                  isError: first,
                  content: [{ type: 'text', text: first ? failure.text : 'done' }],
                  _meta: first && failure.precondition ? { 'uuli/launchPrecondition': true } : {}
                }
              });
            }
          }
        });
        const conflict = 'Port 4100 is already in use.';
        for (const scenario of [
          { action: 'logs', text: 'No recent server output in this session.', retry: true },
          { action: 'status', text: '', retry: true },
          { action: 'inspect', text: 'Folder unavailable.', retry: true },
          { action: 'lookup_cli', text: 'Unknown CLI.', retry: true },
          {
            action: 'start',
            text: 'Unknown launch configuration.',
            precondition: true,
            retry: true
          },
          { action: 'restart', text: conflict, precondition: true, retry: true },
          { action: 'restart', text: conflict, retry: false },
          { action: 'start', text: 'Approval declined. Do not retry.', retry: false },
          { action: 'restart', text: 'Launch timed out.', retry: false },
          { action: 'start', text: '', retry: false },
          { action: 'stop', text: '', retry: false },
          { action: 'open', text: '', retry: false },
          { action: 'run_cli', text: 'Command failed.', retry: false }
        ]) {
          failure = scenario;
          ran.length = 0;
          const { action, retry } = scenario;
          const folder = ['inspect', 'lookup_cli', 'run_cli'].includes(action);
          const call = { name: folder ? 'folder_settings' : 'dev_server', arguments: { action } };
          const progress = action === 'logs' || action === 'status' ? 'start' : 'status';
          const bodies = scriptToolCalls(provider, [
            call,
            { name: 'dev_server', arguments: { action: progress } },
            call
          ]);
          const live = listTurn({ cli: provider });
          const out = await localTurn({ ...base, provider, live });
          closeTurn(live);
          assert.ok(out.ok, action);
          assert.deepEqual(ran, retry ? [action, progress, action] : [action, progress], action);
          assert.match(
            bodies.at(-1)!.messages.at(-1)!.content,
            retry ? /^done$/ : /already failed/,
            action
          );
        }
      }
    );

  test('alternating successful loads cannot reset repeated failures', async (t) => {
    const live = listTurn(OLLAMA_AGENT);
    t.after(() => closeTurn(live));
    let n = 0;
    useOllamaTransport(async (url) => {
      if (url.endsWith('/api/tags')) return Response.json(tags);
      const fn =
        ++n % 2
          ? { name: 'read_text', arguments: {} }
          : { name: 'load_uuli_tools', arguments: { query: 'list_items' } };
      return ndjsonResponse([
        {
          done: true,
          message: n <= 7 ? { tool_calls: [{ function: fn }] } : { content: 'unexpected' }
        }
      ]);
    });
    const out = await localTurn({ ...base, provider: 'ollama', live });
    assert.ok(!out.ok);
    assert.equal(out.why, 'local-repeat');
    assert.equal(out.toolsUsed?.find((t) => t.tool === 'load_uuli_tools')?.done, 3);
    assert.equal(out.toolsUsed?.find((t) => t.tool === 'read_text')?.done, 0);
    assert.equal(n, 7);
  });
  test('chat and metrics keep the local limit reason and discard partial text', async (t) => {
    const { axis } = await import('./fake-embed.ts');
    const { useEmbedder } = await import('@uuli/models');
    useEmbedder(async (texts) => texts.map(() => axis(0)));
    t.after(() => useEmbedder(null));
    const { answerQuestion } = await import('../src/lib/server/ask.ts');
    const { DevCall } = await import('../src/lib/server/ai/turn-metrics.ts');
    const { providerHealth } = await import('../src/lib/server/ai/health.ts');
    useOllamaTransport(async (url) =>
      url.endsWith('/api/tags')
        ? Response.json(tags)
        : ndjsonResponse([
            { done: true, done_reason: 'length', message: { content: 'unfinished' } }
          ])
    );
    const result = await answerQuestion({ question: 'What is on my list?' });
    assert.ok(result.failed);
    assert.match(result.answer, /local model ran out of room/);
    assert.doesNotMatch(result.answer, /unfinished|couldn.t reach/);
    assert.equal(providerHealth(OLLAMA_AGENT), undefined);
    const metrics = new DevCall('ollama', performance.now());
    assert.equal(
      metrics.finish(null, null, null, null, null, 'local-limit').failure,
      'local-limit'
    );
    assert.equal(metrics.finish(null, null, null, null, null, 'server text').failure, 'failed');
  });

  test('catalog failure is visible and leaves provider health alone', async () => {
    const { providerHealth, providerMessage, trackRequest } =
      await import('../src/lib/server/ai/health.ts');
    const live = listTurn(OLLAMA_AGENT);
    useOllamaTransport(async () => Response.json(tags));
    const result = await localTurn({
      ...base,
      live: { ...live, token: 'invalid' },
      provider: 'ollama'
    });
    closeTurn(live);
    assert.ok(!result.ok);
    assert.equal(result.why, 'local-catalog');
    assert.match(providerMessage(OLLAMA_AGENT, result.why), /load the tools/);
    trackRequest(OLLAMA_AGENT)(result);
    assert.equal(providerHealth(OLLAMA_AGENT), undefined);
  });
  test('keeps a progressing local turn beyond twelve rounds', async () => {
    const live = listTurn(OLLAMA_AGENT);
    let n = 0;
    useOllamaTransport(async (url) => {
      if (url.endsWith('/api/tags')) return Response.json(tags);
      assert.ok(url.endsWith('/api/chat'));
      return ndjsonResponse([
        {
          done: true,
          prompt_eval_count: 750,
          eval_count: 5,
          message:
            ++n === 14
              ? { content: 'Finished' }
              : { tool_calls: [{ function: { name: 'list_items', arguments: {} } }] }
        }
      ]);
    });
    const out = await localTurn<string>({ ...base, live, provider: 'ollama' });
    closeTurn(live);
    assert.equal(n, 14);
    assert.ok(out.ok);
    assert.equal(out.value, 'Finished');
    assert.equal(out.tokens, 14 * 755);
    assert.equal(out.toolsUsed?.[0].done, 13);
  });

  test('does not reissue identical failures, execute partial responses, or continue past context limits or Stop', async () => {
    for (const stop of ['failure', 'context', 'length', 'incomplete', 'abort']) {
      const live = listTurn(OLLAMA_AGENT);
      let n = 0;
      const controller = new AbortController();
      useOllamaTransport(async (url) => {
        if (url.endsWith('/api/tags')) return Response.json(tags);
        n++;
        if (n > 4) throw Error('Too many requests');
        if (stop === 'abort') controller.abort();
        return ndjsonResponse([
          {
            done: stop !== 'incomplete',
            done_reason: stop === 'length' ? 'length' : 'stop',
            prompt_eval_count: stop === 'context' ? 8187 : 100,
            eval_count: 5,
            message: {
              tool_calls: [
                {
                  id: 'new-id-' + n,
                  function: {
                    name: 'missing',
                    arguments: n === 1 ? { a: 1, b: 2 } : { b: 2, a: 1 }
                  }
                }
              ]
            }
          }
        ]);
      });
      const out = await localTurn({ ...base, live, provider: 'ollama', signal: controller.signal });
      closeTurn(live);
      assert.equal(out.ok, false, stop);
      if (stop !== 'abort')
        assert.equal(
          out.why,
          stop === 'failure'
            ? 'local-repeat'
            : stop === 'incomplete'
              ? 'local-incomplete'
              : 'local-limit'
        );
      assert.equal(n, stop === 'failure' ? 4 : 1, stop);
      assert.equal(out.toolsUsed?.[0]?.n ?? 0, stop === 'failure' ? 3 : 0, stop);
    }
  });

  test('LM Studio uses loopback SSE, filters embeddings, joins fragmented calls and returns their IDs', async () => {
    const agent: AgentChoice = { cli: 'lmstudio' };
    const dir = join(home, '.lmstudio');
    mkdirSync(join(dir, 'models'), { recursive: true });
    assert.deepEqual(await findProfiles(home, 'lmstudio'), [dir]);
    const detected = (await detectAgents({ home, foldersOnly: true })).find(
      (a) => a.cli === 'lmstudio'
    );
    assert.ok(detected?.path);
    assert.equal(detected.profiles[0].dir, dir);
    assert.equal(isLocalProvider('lmstudio'), true);
    assert.equal(isCloudProvider('lmstudio'), false);
    const live = listTurn(agent);
    const requests: Record<string, unknown>[] = [];
    useLmStudioTransport(async (url, init) => {
      assert.equal(init?.redirect, 'error');
      assert.equal(new URL(url).origin, 'http://127.0.0.1:1234');
      if (url.endsWith('/api/v1/models'))
        return Response.json({
          models: [
            { type: 'embedding', key: 'nomic' },
            { type: 'llm', key: 'local-chat', max_context_length: 8192 }
          ]
        });
      assert.ok(url.endsWith('/v1/chat/completions'));
      const data = JSON.parse(String(init?.body));
      requests.push(data);
      const first = requests.length === 1;
      const deltas = first
        ? [
            { tool_calls: [{ index: 0, id: 'abc', function: { name: 'list_', arguments: '{' } }] },
            { tool_calls: [{ index: 0, function: { name: 'items', arguments: '}' } }] }
          ]
        : [{ content: 'All ' }, { content: 'clear.' }];
      const events = [
        ...deltas.map((delta) => ({ choices: [{ delta }] })),
        { choices: [{ finish_reason: first ? 'tool_calls' : 'stop' }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 4 } }
      ];
      return new Response(
        events.map((d) => 'data: ' + JSON.stringify(d) + '\r\n\r\n').join('') + 'data: [DONE]\n\n'
      );
    });
    assert.equal((await lmStudioReady()).models, 1);
    const mem = await memory();
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      agent,
      aiReadsText: true,
      liveReads: true
    });
    const gate = await openGate('chat');
    const sealed = await gate.seal({ system: [base.system], prompt: [base.prompt] });
    const out = await callAi<string>({
      agent,
      system: sealed.system,
      prompt: sealed.prompt,
      ms: 5000,
      live
    });
    assert.ok(out.ok);
    assert.equal(out.value, 'All clear.');
    assert.equal(out.tokens, 48);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].model, 'local-chat');
    const messages = requests[1].messages as { role: string; tool_call_id?: string }[];
    assert.equal(messages.at(-1)?.tool_call_id, 'abc');
    assert.equal(messages.at(-1)?.role, 'tool');
    assert.equal(out.toolsUsed?.[0].done, 1);
  });
  test('LM Studio refuses an unavailable model and incomplete tool streams', async () => {
    const live = listTurn({ cli: 'lmstudio' });
    let posts = 0;
    useLmStudioTransport(async (url) => {
      if (url.endsWith('/api/v1/models'))
        return Response.json({ models: [{ type: 'llm', key: 'local-chat' }] });
      posts++;
      const delta = {
        tool_calls: [{ id: 'id', index: 0, function: { name: 'list_items', arguments: '{}' } }]
      };
      return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n');
    });
    const req = { ...base, live, provider: 'lmstudio' as const };
    assert.equal((await localTurn({ ...req, model: 'removed' })).ok, false);
    assert.equal(posts, 0);
    const incomplete = await localTurn(req);
    assert.ok(!incomplete.ok);
    assert.equal(incomplete.why, 'local-incomplete');
    assert.equal(posts, 1);
    assert.equal(live.calls, 0);
    closeTurn(live);
  });
  test('local providers reject an entire malformed batch and keep the stop reason', async (t) => {
    const valid = { id: 'one', index: 0, function: { name: 'list_items', arguments: '{}' } };
    const partial = { id: 'two', index: 1, function: { name: 'list_items', arguments: '{' } };
    for (const provider of ['ollama', 'lmstudio'] as const) {
      const live = listTurn({ cli: provider });
      t.after(() => closeTurn(live));
      for (const [invalid, reason, why] of [
        [partial, 'tool_calls', 'local-invalid-call'],
        [{ ...partial, id: '' }, 'length', 'local-limit'],
        ...(provider === 'lmstudio'
          ? [[{ ...valid, index: -1 }, 'tool_calls', 'local-invalid-call'] as const]
          : [])
      ] as const) {
        const message = { tool_calls: [valid, invalid] };
        if (provider === 'ollama')
          useOllamaTransport(async (url) =>
            url.endsWith('/api/tags')
              ? Response.json(tags)
              : ndjsonResponse([{ done: true, done_reason: reason, message }])
          );
        else
          useLmStudioTransport(async (url) =>
            url.endsWith('/api/v1/models')
              ? Response.json({ models: [{ type: 'llm', key: 'local-chat' }] })
              : new Response(
                  'data: ' +
                    JSON.stringify({ choices: [{ delta: message, finish_reason: reason }] }) +
                    '\n\n'
                )
          );
        const result = await localTurn({ ...base, live, provider });
        assert.ok(!result.ok);
        assert.equal(result.why, why, provider);
        assert.equal(live.calls, 0);
      }
    }
  });

  test('only a local coding session gets compact tools and a short system prompt', async () => {
    const { startSession, stopSession } = await import('../src/lib/server/live/session.ts');
    const { chatPrompt } = await import('../src/lib/server/ask.ts');
    const chat = 'local-compact';
    const repo = join(home, 'Code', 'compact');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const access = {
      agent: OLLAMA_AGENT,
      sources: {},
      folders: [],
      liveReads: true,
      liveWrites: true,
      aiReadsText: true
    };
    await (await memory()).setSetting('access', access);
    assert.ok(startSession(chat, repo, access).ok);
    try {
      const prompt = await chatPrompt({ chat, question: 'Check the project' });
      assert.ok(Buffer.byteLength(prompt.system) < 4096);
      assert.match(prompt.system, /managed work session/);
      const live = openTurn({ agent: OLLAMA_AGENT, chat, access, firstLine: 1, now: new Date() });
      assert.ok(live?.write?.session);
      const short = await localCatalog(live, true);
      assert.ok(short);
      const names = short.spec.tools.map((t) => t.name);
      const actions = ['delete_file', 'move_file', 'list_checks', 'run_check', 'commit', 'draft'];
      assert.ok(names.filter((n) => !actions.includes(n)).length <= 8, names.join(','));
      assert.ok(names.includes('delete_file') && names.includes('move_file'));

      assert.equal(names.includes('run_command'), process.platform !== 'linux');
      if (process.platform === 'linux') {
        assert.match(prompt.system, /cannot run tests/);
        assert.equal(
          (await short.call('run_command', { command: 'true' }, live.signal)).isError,
          true
        );
      }
      for (const name of ['read_file', 'edit_file', 'search_files'])
        assert.ok(names.includes(name), names.join(','));
      assert.ok(JSON.stringify(short.spec.tools).length < 10000);
      assert.equal((await short.call('list_items', {}, live.signal)).isError, true);
      assert.equal(
        (await short.call('folder_settings', { action: 'propose' }, live.signal)).isError,
        true
      );
      closeTurn(live);
    } finally {
      stopSession(chat);
    }
  });
});
