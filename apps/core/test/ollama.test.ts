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
const { defaultProfileDir, profileLabelFor } = await import('@uuli/funnel');
const { findProfiles } = await import('../../../packages/funnel/src/agents-detect.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { toLabel } = await import('../src/lib/server/ai/purposes.ts');
const { providerDrivers } = await import('../src/lib/server/ai/provider-driver.ts');
const { assertLoopbackUrl, NonLoopbackError } = await import('../src/lib/server/ai/local-http.ts');
const { OLLAMA_MAX_CTX, listOllamaModels, ollamaReady, useOllamaTransport } =
  await import('../src/lib/server/ai/ollama.ts');
const { openTurn } = await import('../src/lib/server/live/turn.ts');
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
  after(() => useOllamaTransport(null));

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
  after(() => useOllamaTransport(null));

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
});
