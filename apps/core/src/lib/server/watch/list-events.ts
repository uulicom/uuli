// A wake-up only. No message, contact, id or list contents travel on this stream.
const g = globalThis as unknown as {
  uuliListListeners?: Set<(event?: 'chat' | 'model' | 'awake') => void>;
};
const listeners = (g.uuliListListeners ??= new Set());
export function awakeRequested() {
  for (const wake of listeners) wake('awake');
}
export function listUpdated() {
  for (const wake of listeners) wake();
}
// The desktop reads its own chat history. Never put phone data on the wake-up stream.
export function chatUpdated(model = false) {
  for (const wake of listeners) wake(model ? 'model' : 'chat');
}
export function watchList(wake: (event?: 'chat' | 'model' | 'awake') => void) {
  listeners.add(wake);
  return () => listeners.delete(wake);
}

export function listEvents(signal: AbortSignal) {
  const encoder = new TextEncoder();
  let stop: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (line: string) => {
        try {
          controller.enqueue(encoder.encode(line));
        } catch {
          stop();
        }
      };
      const wake = (event?: 'chat' | 'model' | 'awake') =>
        write(event ? 'event: ' + event + '\ndata: refresh\n\n' : 'data: refresh\n\n');
      const ping = setInterval(() => write(': connected\n\n'), 25_000);
      stop = () => {
        clearInterval(ping);
        listeners.delete(wake);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        stop();
        controller.close();
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
      listeners.add(wake);
      write(': connected\n\n');
    },
    cancel() {
      stop();
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }
  });
}
