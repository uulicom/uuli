import { json } from '@sveltejs/kit';
import { memory, uuliHome } from '@uuli/memory';
import { record } from '#lib/server/diagnostics.ts';
import { optimize, storageReport } from '#lib/server/storage.ts';

const options = { headers: { 'cache-control': 'no-store' } };
export async function GET() {
  try {
    const report = await storageReport((await memory()).db, uuliHome());
    record('storage.local', { action: 'measure', result: 'done' });
    return json(report, options);
  } catch {
    record('storage.local', { action: 'measure', result: 'failed' });
    return json({}, { ...options, status: 500 });
  }
}

export async function POST({ request }) {
  if (request.headers.get('x-uuli-optimize') !== 'confirmed')
    return new Response(null, { status: 400 });
  try {
    const { activeChats } = await import('#lib/server/chats.ts');
    const result = Object.keys(activeChats()).length
      ? 'busy'
      : await optimize((await memory()).db, uuliHome());
    record('storage.local', { action: 'optimize', result });
    return json({ result }, options);
  } catch {
    record('storage.local', { action: 'optimize', result: 'failed' });
    return json({ result: 'failed' }, { ...options, status: 500 });
  }
}
