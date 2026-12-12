import type { ProgressView } from '#lib/chats/progress.ts';
import { watchAnswer } from '#lib/server/chats.ts';

/**
 * What the answer a chat is making is doing, as server-sent events: each message is
 * the steps and the answer so far, and `end` comes once the chat has nothing more to answer, at
 * once when it is not answering.
 */
export function GET({ params }) {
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
      stop = watchAnswer(params.id, (view: ProgressView | null) => {
        if (!open) return;
        if (!view) {
          stop?.();
          end();
          return;
        }
        controller.enqueue(enc.encode(`data: ${JSON.stringify(view)}\n\n`));
      });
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
