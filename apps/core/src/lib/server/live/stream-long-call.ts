// Internal callers and diagnostics read JSON. For an HTTP client waiting on a
// slow tool, send SSE heartbeats until the same authenticated JSON reply arrives.
const PING_MS = 15_000;

export async function streamLongCall(
  reply: Promise<Response>,
  tokens: readonly (string | number | undefined)[],
  signal: AbortSignal
) {
  const slow = Promise.withResolvers<null>();
  const delay = setTimeout(() => slow.resolve(null), PING_MS);
  const quick = await Promise.race([reply, slow.promise]).finally(() => clearTimeout(delay));
  if (quick || !tokens.length || signal.aborted) return quick ?? reply;

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval>;
  const stop = () => {
    clearInterval(timer);
    signal.removeEventListener('abort', stop);
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (s: string) => controller.enqueue(encoder.encode(s));
      const event = (data: unknown) =>
        send('event: message\ndata: ' + JSON.stringify(data) + '\n\n');
      let progress = 0;
      const ping = () => {
        progress++;
        send(': waiting for tool\n\n');
        for (const progressToken of tokens) {
          if (progressToken !== undefined)
            event({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken, progress }
            });
        }
      };
      ping();
      timer = setInterval(ping, PING_MS);
      signal.addEventListener('abort', stop, { once: true });
      void reply
        .then((r) => r.json())
        .then((body) => {
          for (const answer of Array.isArray(body) ? body : [body]) event(answer);
          controller.close();
        })
        .catch(() => controller.error(Error('Tool response unavailable')))
        .finally(stop);
    },
    cancel: stop
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' }
  });
}
