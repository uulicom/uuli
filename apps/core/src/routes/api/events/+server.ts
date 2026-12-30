import { error } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { watchList } from '#lib/server/watch/list-events.ts';
import { watchPermits } from '#lib/server/ai/permits.ts';
import { watchAnswer } from '#lib/server/chats.ts';
import { restoreHandoffs } from '#lib/server/workflows/proposals.ts';
import { restoreWorkflowInputs } from '#lib/server/workflows/input.ts';

type Subscription = {
  watch: string[];
  cursors?: Record<string, string>;
  revision?: number;
};
const streams = new Map<string, (update: Subscription) => void>();
const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

export async function POST({ request }: { request: Request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const { streamId, watch, cursors, revision } = (await request.json().catch(() => null)) ?? {};
  if (
    !validId(streamId) ||
    !Array.isArray(watch) ||
    watch.length > 32 ||
    !watch.every(validId) ||
    (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) ||
    (cursors !== undefined &&
      (!cursors ||
        typeof cursors !== 'object' ||
        Array.isArray(cursors) ||
        !Object.entries(cursors).every(
          ([key, value]) => watch.includes(key) && typeof value === 'string' && value.length <= 160
        )))
  )
    error(400);
  const update = streams.get(streamId);
  if (!update) error(404);
  update({ watch, cursors, revision });
  return new Response(null, { status: 204 });
}

export function GET({ url, request }: { url: URL; request: Request }) {
  const id = url.searchParams.get('id');
  if (!validId(id)) error(400);
  if (streams.has(id)) error(409);
  const encoder = new TextEncoder();
  const { signal } = request;
  let close: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const watching = new Map<string, () => void>();
      function write(packet: string) {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(packet + '\n\n'));
        } catch {
          close();
        }
      }
      function emit(name: string, value: unknown) {
        write('event: ' + name + '\ndata: ' + JSON.stringify(value));
      }
      let revision = 0;
      function update(next: Subscription) {
        // A slower previous POST must never resurrect a tile that has closed.
        if (next.revision !== undefined && next.revision <= revision) return;
        revision = next.revision ?? revision + 1;
        const desired = new Set(next.watch);
        for (const [chatId, stop] of watching) {
          if (desired.has(chatId)) continue;
          stop();
          watching.delete(chatId);
        }
        for (const chatId of desired) {
          if (closed || watching.has(chatId)) continue;
          const stop = watchAnswer(
            chatId,
            (view, cursor) => {
              if (view) emit('progress', { chatId, view, cursor });
              else {
                watching.get(chatId)?.();
                watching.delete(chatId);
                emit('progress-end', { chatId });
              }
            },
            next.cursors && Object.hasOwn(next.cursors, chatId) ? next.cursors[chatId] : undefined
          );
          if (!stop) emit('progress-end', { chatId });
          else if (closed) stop();
          else watching.set(chatId, stop);
        }
      }
      const ping = () => write(': connected');
      const timer = setInterval(ping, 25000);
      const unlist = watchList((name) => emit(name ?? 'kept', 'refresh'));
      let unwatch: (() => void) | undefined;
      function abort() {
        if (closed) return;
        close();
        try {
          controller.close();
        } catch {
          // The reader may already have cancelled the stream.
        }
      }
      close = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        streams.delete(id);
        signal.removeEventListener('abort', abort);
        unlist();
        unwatch?.();
        for (const stop of watching.values()) stop();
        watching.clear();
      };
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      streams.set(id, update);
      ping();
      // Allow cancellation and progress subscriptions while restoring saved questions.
      async function restore() {
        await restoreHandoffs();
        if (closed) return;
        await restoreWorkflowInputs((await memory()).db);
        if (closed) return;
        unwatch = watchPermits((asks) => emit('permits', asks));
        if (closed) unwatch();
      }
      void restore().catch(() => {
        if (!closed) abort();
      });
    },
    cancel() {
      close();
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }
  });
}
