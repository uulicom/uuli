import { positions } from './diagnostic-frames.ts';
export async function clientFrames(error: unknown) {
  return Promise.all(
    positions(error, 'client').map(async ({ base, line, column }) => {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(base));
      const file = Array.from(new Uint8Array(hash).slice(0, 6), (n) =>
        n.toString(16).padStart(2, '0')
      ).join('');
      return { file, line, column };
    })
  );
}
// No raw exception or page address reaches the server, even for an unknown thrown value.
export function reportError(
  error: unknown,
  where: string,
  source: 'boundary' | 'window-error' | 'rejection' | 'sveltekit' = 'boundary'
): void {
  void clientFrames(error)
    .catch(() => [])
    .then((frames) =>
      fetch('/api/page-error', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ area: where === 'a chat line' ? 'chat' : 'page', source, frames }),
        keepalive: true
      })
    )
    .catch(() => {});
}
