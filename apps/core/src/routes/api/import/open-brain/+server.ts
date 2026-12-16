import { z } from 'zod';
import { record } from '#lib/server/diagnostics.ts';
import { json } from '@sveltejs/kit';
import { BrainError, credentials, readThoughts } from '#lib/server/ai/open-brain.ts';
import {
  beginImportChange,
  importOpenBrain,
  resolveConflict
} from '#lib/server/import/open-brain.ts';
import { updateGate } from '#lib/server/updates.ts';

function failure(reason: unknown) {
  return {
    phase: 'error',
    ok: false,
    why:
      reason instanceof BrainError
        ? reason.message
        : 'Uuli couldn’t finish importing. Try again to finish. Matching thoughts will be skipped.'
  };
}

export async function POST({ request }: { request: Request }) {
  let access;
  try {
    access = credentials(await request.json().catch(() => null));
  } catch (e) {
    return json(failure(e), { status: 400 });
  }
  const finish = beginImportChange();
  if (!finish)
    return json(failure(new BrainError('An Open Brain import or removal is already running.')), {
      status: 409
    });
  const cancel = new AbortController();
  const signal = AbortSignal.any([request.signal, cancel.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // The normal write guard ends when SvelteKit sends the response headers.
      updateGate.writes++;
      function send(data: object) {
        if (!cancel.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(data) + '\n'));
      }
      const counts = {
        total: 0,
        restricted: 0,
        found: 0,
        imported: 0,
        already: 0,
        updated: 0,
        kept: 0,
        deleted: 0,
        review: 0,
        empty: 0,
        held: {} as Record<string, number>
      };
      try {
        await readThoughts(
          access,
          signal,
          (total, restricted) => {
            Object.assign(counts, { total, restricted });
            send({ phase: 'reading', ...counts });
          },
          async (rows) => {
            const batch = await importOpenBrain(rows, signal, access.ref);
            counts.updated += batch.updated;
            counts.kept += batch.kept;
            counts.deleted += batch.deleted;
            counts.review += batch.conflicts.length;
            counts.found += batch.found;
            counts.imported += batch.imported;
            counts.already += batch.already;
            counts.empty += batch.empty;
            for (const [reason, n] of Object.entries(batch.held))
              counts.held[reason] = (counts.held[reason] ?? 0) + n;
            send({
              phase: 'importing',
              ...counts,
              ...(batch.conflicts.length ? { conflicts: batch.conflicts } : {})
            });
          }
        );
        signal.throwIfAborted();
        send({ phase: 'done', ok: true, ...counts });
        record('openBrain.import', { outcome: counts.review ? 'review' : 'complete' });
      } catch (e) {
        record('openBrain.import', { outcome: signal.aborted ? 'cancelled' : 'failed' });
        send(failure(e));
      } finally {
        updateGate.writes--;
        finish();
        if (!cancel.signal.aborted) controller.close();
      }
    },
    cancel() {
      cancel.abort();
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' }
  });
}

const decision = z.strictObject({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  incoming: z.string().min(1),
  at: z.iso.datetime(),
  choice: z.enum(['local', 'remote'])
});
export async function PATCH({ request }: { request: Request }) {
  const input = decision.safeParse(await request.json().catch(() => null));
  if (!input.success) return json({ ok: false }, { status: 400 });
  const finish = beginImportChange();
  if (!finish) return json({ ok: false }, { status: 409 });
  try {
    const { key, incoming, at, choice } = input.data;
    const ok = await resolveConflict(key, incoming, at, choice);
    record('openBrain.import', { outcome: ok ? choice : 'stale' });
    return json({ ok }, { status: ok ? 200 : 409 });
  } catch {
    record('openBrain.import', { outcome: 'failed' });
    return json({ ok: false }, { status: 500 });
  } finally {
    finish();
  }
}
