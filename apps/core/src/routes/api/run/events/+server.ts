import type { RunEvent } from '@uuli/contract';
import { currentRunId, getRun } from '#lib/server/pipeline.ts';

/** The run's events as a server-sent stream, replaying what already happened first. */
export function GET({ url }) {
  const run = getRun(url.searchParams.get('id') ?? currentRunId() ?? '');
  if (!run) return new Response('no run', { status: 404 });
  const enc = new TextEncoder();
  let listener: ((e: RunEvent) => void) | null = null;
  const stream = new ReadableStream({
    start(controller) {
      const send = (e: RunEvent) =>
        controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
      for (const e of run.events) send(e);
      if (run.done) {
        controller.close();
        return;
      }
      listener = (e) => {
        send(e);
        if (e.type === 'reveal' || e.type === 'error') {
          run.listeners.delete(listener!);
          controller.close();
        }
      };
      run.listeners.add(listener);
    },
    cancel() {
      if (listener) run.listeners.delete(listener);
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }
  });
}
