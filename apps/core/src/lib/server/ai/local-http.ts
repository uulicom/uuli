// Shared loopback-only HTTP client for local LLM servers (Ollama and LM Studio). Refuses every non-loopback address before fetch.
import { isSandboxed } from '@uuli/platform';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export type LocalHttpTransport = (url: string, init?: RequestInit) => Promise<Response>;

export class NonLoopbackError extends Error {
  constructor(url: string) {
    super(`Local LLM transport only permits loopback HTTP addresses, refused: ${url}`);
    this.name = 'NonLoopbackError';
  }
}

export class LocalServerUnavailable extends Error {
  constructor(message = 'Local inference server is unavailable.') {
    super(message);
    this.name = 'LocalServerUnavailable';
  }
}

/** Verifies that `rawUrl` targets only plain HTTP on a loopback host with no credentials. */
export function assertLoopbackUrl(rawUrl: string): URL {
  const parsed = URL.parse(rawUrl);
  if (
    !parsed ||
    parsed.protocol !== 'http:' ||
    !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) ||
    parsed.username ||
    parsed.password
  ) {
    throw new NonLoopbackError(rawUrl);
  }
  return parsed;
}

/**
 * Fetches a verified loopback URL. In a sandbox with no test `transport`, throws
 * `LocalServerUnavailable` without touching the network.
 */
export async function localFetch(
  rawUrl: string,
  init: RequestInit = {},
  transport?: LocalHttpTransport | null
): Promise<Response> {
  const checked = assertLoopbackUrl(rawUrl);
  init = { ...init, redirect: 'error' };
  if (transport) return transport(checked.href, init);
  if (isSandboxed()) throw new LocalServerUnavailable('No local LLM network access in a sandbox.');
  return fetch(checked.href, init);
}

/** Reads a streaming NDJSON response body object by object. */
export async function readNdjsonStream(
  body: ReadableStream<Uint8Array>,
  onObject: (obj: Record<string, unknown>) => void,
  signal?: AbortSignal,
  format: 'ndjson' | 'sse' = 'ndjson'
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  const flushLine = (line: string) => {
    const trimmed =
      format === 'sse' ? (line.startsWith('data:') ? line.slice(5).trim() : '') : line.trim();
    if (!trimmed || trimmed === '[DONE]') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw Error('Invalid local model stream.');
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      onObject(parsed as Record<string, unknown>);
  };
  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = pending.indexOf('\n')) >= 0) {
        flushLine(pending.slice(0, nl));
        pending = pending.slice(nl + 1);
      }
    }
    pending += decoder.decode();
    flushLine(pending);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Fallback name/family check for embedding-only local models when capabilities are omitted. */
export function isEmbeddingModelName(name: string, family?: string): boolean {
  if (/(?:^|[-_/:.])(?:embed(?:ding)?s?|rerank(?:er)?)(?:$|[-_/:.])/i.test(name)) return true;
  if (family && /(?:^|[-_])(?:nomic-bert|bert|bge|e5)(?:$|[-_])/i.test(family)) return true;
  return false;
}
