import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { hostedVideos, type VideoUpdate } from '#lib/chats/hosted-video.ts';
import { playHostedVideo } from '#lib/server/ai/page.ts';
import {
  keepVideo,
  readVideo,
  releaseVideo,
  VideoSpaceError,
  allowAuto
} from '#lib/server/ai/video-download.ts';
import { isScratchCopy } from '#lib/server/homes.ts';
import type { RequestHandler } from './$types';

function checkDev() {
  if (!import.meta.env.DEV || process.env.VITE_UULI_DESKTOP_DEV !== 'daily' || isScratchCopy())
    error(404);
}

export const GET: RequestHandler = ({ url, request }) => {
  checkDev();
  return (
    readVideo(
      url.pathname,
      url.searchParams.get('clip') ?? '',
      request.headers.get('range'),
      request.method === 'HEAD'
    ) ?? error(404)
  );
};
export const DELETE: RequestHandler = async ({ url }) => {
  checkDev();
  await releaseVideo(url.pathname, url.searchParams.get('clip') ?? '');
  return new Response(null, { status: 204 });
};

export const POST: RequestHandler = async ({ params, request, url }) => {
  checkDev();
  const action = request.headers.get('x-uuli-play') ?? '';
  if (
    !/^[0-3]$/.test(params.slot) ||
    !['video', 'override', 'auto', 'status', 'always', 'off'].includes(action)
  )
    error(404);
  // Only an existing answer can supply the address. The client sends no URL.
  const mem = await memory();
  const { rows } = await mem.db.query<{ text: string; created_at: string | Date }>(
    "select text,created_at from chat_messages where chat_id=$1 and id=$2 and role='uuli' and not failed",
    [params.id, params.line]
  );
  const line = rows[0];
  const slot = Number(params.slot);
  const host = line && hostedVideos(line.text)[slot]?.source;
  if (!host || host !== request.headers.get('x-uuli-video-host')) error(404);
  const key = 'videoAuto:' + host;
  if (action === 'always' || action === 'off') {
    const since = action === 'always' ? Date.now() : 0;
    await mem.setSetting(key, since);
    return json({ enabled: !!since });
  }
  if (action === 'status' || action === 'auto') {
    const since = await mem.getSetting<number>(key);
    const eligible = allowAuto(
      since,
      new Date(line.created_at).getTime(),
      (await mem.getSetting<AccessChoice>('access'))?.privateMode
    );
    if (action === 'status') return json({ enabled: !!since, eligible });
    if (!eligible) error(403);
  }
  const cancel = new AbortController();
  const signal = AbortSignal.any([request.signal, cancel.signal]);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(update: VideoUpdate) {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(update) + '\n'));
      }
      let last = -Infinity;
      try {
        const clip = await playHostedVideo(line.text, slot, signal, host, {
          override: action === 'override',
          progress(received, total) {
            const now = performance.now();
            if (now - last < 100 && received !== total) return;
            last = now;
            send({ kind: 'progress', received, total });
          }
        });
        if (!clip) send({ kind: 'failed' });
        else if (signal.aborted) await clip.file.close();
        else
          send({
            kind: 'ready',
            ticket: keepVideo(url.pathname, clip),
            type: clip.type,
            size: clip.size
          });
      } catch (e) {
        send(e instanceof VideoSpaceError ? { kind: 'space', space: e.space } : { kind: 'failed' });
      } finally {
        if (!cancel.signal.aborted) controller.close();
      }
    },
    cancel() {
      cancel.abort();
    }
  });
  return new Response(body, {
    headers: {
      'content-type': 'application/x-ndjson',
      'cache-control': 'private, no-store, no-transform',
      'x-content-type-options': 'nosniff'
    }
  });
};
