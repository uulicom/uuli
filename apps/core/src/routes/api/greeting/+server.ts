import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { setupLine } from '#lib/flow/setup-script.ts';
import { greetingAudio } from '#lib/server/greeting.ts';

// Only a known beat can be synthesized. No user text goes into the greeting cache.
export async function GET({ url }) {
  const line = setupLine(
    url.searchParams.get('step') ?? 'compare',
    Number(url.searchParams.get('beat') ?? 0),
    process.platform
  );
  if (!line) return new Response(null, { status: 404 });
  const out = await greetingAudio(line);
  if (isUnavailable(out)) return json(out);
  if (!out) return new Response('no voice', { status: 503 });
  return new Response(new Uint8Array(out.audio), {
    headers: { 'content-type': out.type, 'x-uuli-text': encodeURIComponent(line) }
  });
}
