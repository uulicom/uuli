import { json, error } from '@sveltejs/kit';
import { forgetLaunch, launchGrants } from '#lib/server/live/launch.ts';
import type { PermitAsk } from '#lib/permits/types.ts';
import { watchPermits } from '#lib/server/ai/permits.ts';

export async function POST({ request }) {
  const body = await request.json();
  const app = body?.forget;
  if (typeof app !== 'string' || !/^[a-f0-9]{64}$/.test(app)) error(400);
  await forgetLaunch(app);
  return json({ ok: true });
}
/**
 * The tools waiting for the user's yes, as server-sent events: each message is every card waiting
 * now, sent at once and again each time one comes or goes.
 * docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
 */
export function GET(event?: { url: URL }) {
  if (event?.url.searchParams.has('apps')) return launchGrants().then((grants) => json({ grants }));
  const enc = new TextEncoder();
  let stop: (() => void) | null = null;
  const stream = new ReadableStream({
    async start(controller) {
      const { restoreHandoffs } = await import('#lib/server/workflows/proposals.ts');
      const { memory } = await import('@uuli/memory');
      const { restoreWorkflowInputs } = await import('#lib/server/workflows/input.ts');
      await restoreHandoffs();
      await restoreWorkflowInputs((await memory()).db);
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
