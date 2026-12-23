import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { discoverProjects } from '#lib/server/project-discovery.ts';
import { record } from '#lib/server/diagnostics.ts';

const query = z.strictObject({ path: z.string().min(1).max(4096).optional() });

export async function POST({ request }: { request: Request }) {
  const body = query.safeParse(await request.json().catch(() => null));
  if (!body.success) error(400);
  const sessions = !!body.data.path;
  try {
    const result = await discoverProjects(request.signal, body.data.path);
    record('project.discovery', { sessions, outcome: result.status });
    return json(result, { headers: { 'cache-control': 'no-store' } });
  } catch {
    record('project.discovery', { sessions, outcome: 'failed' }, 'warn');
    error(503, 'Couldn’t check for recent projects.');
  }
}
