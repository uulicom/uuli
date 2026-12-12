import type { PermitAsk } from '#lib/permits/types.ts';
import { watchPermits } from '#lib/server/ai/permits.ts';

/**
 * The tools waiting for the user's yes, as server-sent events: each message is every card waiting
 * now, sent at once and again each time one comes or goes.
 * docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
 */
export function GET() {
  const enc = new TextEncoder();
  let stop: (() => void) | null = null;
  const stream = new ReadableStream({
    start(controller) {
      stop = watchPermits((asks: PermitAsk[]) => {
        try {
          controller.enqueue(enc.encode(`data: ${JSON.stringify(asks)}\n\n`));
        } catch {
          stop?.();
        }
      });
    },
    cancel() {
      stop?.();
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }
  });
}
