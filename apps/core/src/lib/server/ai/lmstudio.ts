import type { ModelOption } from '../../chats/models.ts';
import {
  localFetch,
  readNdjsonStream,
  isEmbeddingModelName,
  type LocalHttpTransport
} from './local-http.ts';
import type { LocalMessage } from './ollama.ts';

const base = 'http://127.0.0.1:1234';
let transport: LocalHttpTransport | null = null;
export function useLmStudioTransport(next: LocalHttpTransport | null) {
  transport = next;
}

type Model = { id: string; label: string; contextLength?: number; supportsTools: boolean };
type Instance = { id?: string; config?: { context_length?: number } };
type Entry = {
  type?: string;
  key?: string;
  display_name?: string;
  max_context_length?: number;
  capabilities?: { trained_for_tool_use?: boolean };
  loaded_instances?: Instance[];
};

export async function listLmStudioModels(stop?: AbortSignal): Promise<Model[]> {
  const probe = AbortSignal.timeout(2500);
  const signal = stop ? AbortSignal.any([probe, stop]) : probe;
  const res = await localFetch(base + '/api/v1/models', { signal }, transport);
  if (!res.ok) throw Error('Could not list LM Studio models.');
  const { models } = (await res.json()) as { models: Entry[] };
  return models.flatMap((m) => {
    if (m.type !== 'llm' || !m.key || isEmbeddingModelName(m.key)) return [];
    return [
      {
        id: m.key,
        label: m.display_name || m.key,
        contextLength: m.loaded_instances?.[0]?.config?.context_length ?? m.max_context_length,
        supportsTools: m.capabilities?.trained_for_tool_use !== false
      }
    ];
  });
}

export async function discoverLmStudioOptions(strict = false): Promise<ModelOption[]> {
  return (
    await listLmStudioModels().catch((e) => {
      if (strict) throw e;
      return [];
    })
  ).map(({ id, label }) => ({
    id,
    label,
    efforts: [],
    defaultEffort: ''
  }));
}

export async function lmStudioReady() {
  try {
    const models = await listLmStudioModels();
    return {
      ok: !!models.length,
      models: models.length,
      message: models.length
        ? undefined
        : 'Download a chat model in LM Studio, then choose Connect again.'
    };
  } catch {
    return {
      ok: false,
      models: 0,
      message: 'Start the LM Studio local server on port 1234, then choose Connect again.'
    };
  }
}

function openAiMessage({ role, content, tool_calls, tool_call_id, images }: LocalMessage) {
  if (images?.length) {
    return {
      role,
      content: [
        { type: 'text', text: content },
        ...images.map((data) => {
          const mime = data.startsWith('/9j/') ? 'jpeg' : data.startsWith('UklGR') ? 'webp' : 'png';
          return {
            type: 'image_url',
            image_url: { url: 'data:image/' + mime + ';base64,' + data }
          };
        })
      ]
    };
  }
  return { role, content, tool_calls, tool_call_id };
}

type Fragment = { index: number; id?: string; function?: { name?: string; arguments?: string } };
type Event = {
  error?: unknown;
  choices?: {
    delta?: { content?: string; reasoning_content?: string; tool_calls?: Fragment[] };
    finish_reason?: string;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

// Convert OpenAI-compatible deltas to complete function calls before the shared tool loop
// can execute anything. Arguments and IDs can span packets, with usage after finish_reason.
export async function streamLmStudio(
  body: Record<string, unknown>,
  signal: AbortSignal,
  emit: (chunk: Record<string, unknown>) => void
) {
  const response = await localFetch(
    base + '/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal,
      body: JSON.stringify({
        model: body.model,
        messages: (body.messages as LocalMessage[]).map(openAiMessage),
        tools: body.tools,
        stream: true,
        stream_options: { include_usage: true },
        ...(body.format
          ? {
              response_format: {
                type: 'json_schema',
                json_schema: { name: 'response', schema: body.format }
              }
            }
          : {})
      })
    },
    transport
  );
  if (!response.ok || !response.body) throw Error('LM Studio unavailable.');
  const calls = new Map<
    number,
    { id: string; type: 'function'; function: { name: string; arguments: string } }
  >();
  let reason: string | undefined;
  let usage: Event['usage'];
  await readNdjsonStream(
    response.body,
    (event: Event) => {
      if (event.error) throw Error('LM Studio request failed.');
      const choice = event.choices?.[0];
      usage = event.usage ?? usage;
      reason = choice?.finish_reason ?? reason;
      const delta = choice?.delta;
      if (!delta) return;
      if (delta.content || delta.reasoning_content)
        emit({ message: { content: delta.content, thinking: delta.reasoning_content } });
      for (const part of delta.tool_calls ?? []) {
        if (!Number.isInteger(part?.index) || part.index < 0) {
          emit({ invalidCall: true });
          continue;
        }
        const call = calls.get(part.index) ?? {
          id: '',
          type: 'function',
          function: { name: '', arguments: '' }
        };
        call.id += part.id ?? '';
        call.function.name += part.function?.name ?? '';
        call.function.arguments += part.function?.arguments ?? '';
        calls.set(part.index, call);
      }
    },
    signal,
    'sse'
  );
  signal.throwIfAborted();
  if (!reason || !['length', 'stop', 'tool_calls'].includes(reason)) return;
  const tool_calls = [...calls.values()];
  emit({
    done: true,
    invalidCall:
      (reason === 'tool_calls' && !tool_calls.length) ||
      tool_calls.some((c) => !c.id || !c.function.name),
    done_reason: reason,
    prompt_eval_count: usage?.prompt_tokens,
    eval_count: usage?.completion_tokens,
    message: { tool_calls }
  });
}
