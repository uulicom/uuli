import type { ProgressView } from '#lib/chats/progress.ts';
import { watchAnswer } from '#lib/server/chats.ts';

/**
 * What the answer a chat is making is doing, as server-sent events: each message is
 * the steps and the answer so far, and `end` comes once the chat has nothing more to answer, at
 * once when it is not answering.
 */
export function GET({ params, request, url }) {
  // Extra simultaneous answers use one-shot reads to leave connections free for actions.
  if (url.searchParams.get('snapshot') === '1') {
    let view: ProgressView | null = null;
    const unsubscribe = watchAnswer(params.id, (next) => {
      view = next;
    });
    unsubscribe?.();
    return Response.json(
      { active: !!unsubscribe, view },
      { headers: { 'cache-control': 'no-store' } }
    );
  }
  const lastEventSeq =
    request.headers.get('last-event-id') ?? url.searchParams.get('lastEventSeq') ?? undefined;
  const enc = new TextEncoder();
  let stop: (() => void) | null = null;
  const stream = new ReadableStream({
    start(controller) {
      let open = true;
      const end = () => {
        if (!open) return;
        open = false;
        controller.enqueue(enc.encode('event: end\ndata: {}\n\n'));
        controller.close();
      };
      stop = watchAnswer(
        params.id,
        (view: ProgressView | null, cursor?: string) => {
          if (!open) return;
          if (!view) {
            stop?.();
            end();
            return;
          }
          controller.enqueue(
            enc.encode((cursor ? 'id: ' + cursor + '\n' : '') + `data: ${JSON.stringify(view)}\n\n`)
          );
        },
        lastEventSeq
      );
      if (!stop) end();
    },
    cancel() {
      stop?.();
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }
  });
}
