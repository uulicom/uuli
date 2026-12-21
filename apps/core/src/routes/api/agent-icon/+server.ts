import { agentIcon } from '#lib/server/agent-icon.ts';

/** A provider's icon from this Mac (its app, or a browser's saved site icon). 404 draws a letter. */
export async function GET({ url }) {
  const name = url.searchParams.get('cli');
  const cli =
    name === 'codex' ||
    name === 'grok' ||
    name === 'agy' ||
    name === 'ollama' ||
    name === 'lmstudio'
      ? name
      : 'claude';
  const icon = await agentIcon(cli);
  if (!icon) return new Response('none', { status: 404 });
  return new Response(new Uint8Array(icon), {
    headers: { 'content-type': 'image/png', 'cache-control': 'max-age=3600' }
  });
}
