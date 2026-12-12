// The Mac shell asks this every half second while the core starts, and opens
// the window once it answers 200. It stays instant: memory is opened only when asked
// (`?memory=1`, the staged app's smoke test), and then it says which engine answered.
import { json } from '@sveltejs/kit';
import { memory, memoryEngine } from '@uuli/memory';
import pkg from '../../../../package.json' with { type: 'json' };
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  if (!url.searchParams.has('memory')) return json({ ok: true, version: pkg.version });
  const mem = await memory();
  await mem.db.query('select 1');
  return json({ ok: true, version: pkg.version, memory: memoryEngine() });
};
