import { nativeEvents } from '#lib/server/diagnostic-native.ts';
import { record } from '#lib/server/diagnostics.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
  const parsed = nativeEvents['voice.state'].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const { reason } = parsed.data;
  const failed = [
    'decode-failed',
    'transcription-failed',
    'playback-failed',
    'insert-failed',
    'timeout',
    'drawing-timeout'
  ].includes(reason);
  const warning = [
    'denied',
    'unavailable',
    'disconnected',
    'interrupted',
    'silent',
    'no-speech',
    'unverified'
  ].includes(reason);
  record('voice.state', parsed.data, failed ? 'error' : warning ? 'warn' : 'info');
  return new Response(null, { status: 204 });
};
