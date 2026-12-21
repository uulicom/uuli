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
        if (n > 2) throw Error('Too many requests');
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
      assert.equal(n, stop === 'failure' ? 2 : 1, stop);
      assert.equal(out.toolsUsed?.[0]?.n ?? 0, stop === 'failure' ? 1 : 0, stop);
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
    assert.equal((await localTurn(req)).ok, false);
    assert.equal(posts, 1);
    assert.equal(live.calls, 0);
    closeTurn(live);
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
      assert.ok(names.length <= 8);
      for (const name of ['read_file', 'edit_file', 'search_files', 'run_command'])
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
