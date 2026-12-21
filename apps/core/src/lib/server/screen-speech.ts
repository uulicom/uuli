// Prepare at most the first complete line on this Mac. The stream can never play audio.
// A matching final script, a live exchange and a fresh privacy check are required to use it.
import { SHAPED_TOOL } from './ai/turn-text.ts';
import { sensitiveInput } from './direct-input.ts';
import { speak, speakable } from './voice.ts';

async function synthesize(line: string, signal?: AbortSignal) {
  if ((await speakable(line)) !== line || signal?.aborted) return null;
  const result = await speak(line, { provider: 'uuli' }, { checked: true });
  return result && 'audio' in result ? result : null;
}

type Prepared = { line: string; audio: ReturnType<typeof synthesize> };
let ready: (Prepared & { exchange: string }) | undefined;

export function forgetSpeech(exchange: string) {
  if (ready?.exchange === exchange) ready = undefined;
}

export function takeSpeech(exchange: string, words: string) {
  if (!ready || ready.exchange !== exchange) return;
  const item = ready;
  ready = undefined;
  if (item.line === words) return item.audio;
}

export function screenSpeech(signal?: AbortSignal, make = synthesize) {
  let index: number | undefined;
  let prefix = '';
  let prepared: Prepared | undefined;
  function event(message: Record<string, unknown>) {
    if (prepared || signal?.aborted || message.type !== 'stream_event') return;
    const e = message.event as
      | {
          type?: string;
          index?: number;
          content_block?: { type?: string; name?: string };
          delta?: { type?: string; partial_json?: unknown };
        }
      | undefined;
    if (!e) return;
    if (e.type === 'message_start' || (e.type === 'content_block_stop' && e.index === index))
      index = undefined;
    if (
      e.type === 'content_block_start' &&
      e.content_block?.type === 'tool_use' &&
      e.content_block.name === SHAPED_TOOL
    ) {
      prefix = '';
      index = e.index;
    }
    if (
      index === undefined ||
      e.index !== index ||
      e.type !== 'content_block_delta' ||
      e.delta?.type !== 'input_json_delta' ||
      typeof e.delta.partial_json !== 'string'
    )
      return;
    if (prefix.length + e.delta.partial_json.length > 8192) {
      index = undefined;
      return;
    }
    prefix += e.delta.partial_json;
    // Close the first step only after a complete JSON string, including any escaped quotes.
    const match = /"speech"\s*:\s*"(?:[^"\\]|\\.)*"/.exec(prefix);
    if (!match) return;
    index = undefined;
    let value: unknown;
    try {
      value = JSON.parse(prefix.slice(0, match.index + match[0].length) + '}]}').steps?.[0]?.speech;
    } catch {
      return;
    }
    const line = typeof value === 'string' ? value.trim() : '';
    if (line && line.length <= 1000 && !sensitiveInput(line))
      prepared = { line, audio: make(line, signal).catch(() => null) };
  }
  return {
    event,
    confirm(exchange: string, first?: string) {
      if (!prepared || signal?.aborted || prepared.line !== first) return;
      ready = { exchange, ...prepared };
      setTimeout(() => forgetSpeech(exchange), 8000).unref();
    }
  };
}
