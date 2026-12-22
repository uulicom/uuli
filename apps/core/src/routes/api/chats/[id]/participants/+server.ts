import { error, json, isHttpError } from '@sveltejs/kit';
import { withIdleChat } from '#lib/server/chats.ts';
import { consultation, consult } from '#lib/server/workflows/consult.ts';

export async function POST({ params, request }) {
  const body = consultation.safeParse(await request.json());
  if (!body.success) error(400);
  if (request.headers.get('accept') === 'application/x-ndjson') {
    const encoder = new TextEncoder();
    let closed = false;
    const stream = new ReadableStream({
      async start(controller) {
        function emit(data: unknown) {
          if (!closed) controller.enqueue(encoder.encode(JSON.stringify(data) + '\n'));
        }
        try {
          await withIdleChat(params.id, () => consult(params.id, body.data, request.signal, emit));
          emit({ done: true });
        } catch (e) {
          emit({ error: isHttpError(e) ? e.status : 500 });
        } finally {
          if (!closed) controller.close();
        }
      },
      cancel() {
        closed = true;
      }
    });
    return new Response(stream, {
      headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' }
    });
  }
  await withIdleChat(params.id, () => consult(params.id, body.data, request.signal));
  return json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
