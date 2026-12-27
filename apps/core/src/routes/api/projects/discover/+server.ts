import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { reference } from '#lib/server/project-continuations.ts';
import { discoverContinuations, discoverProjects } from '#lib/server/project-discovery.ts';
import { record } from '#lib/server/diagnostics.ts';

const query = z.union([
  z.strictObject({ path: z.string().min(1).max(4096).optional() }),
  z.strictObject({ recent: z.literal(true) }),
  z.strictObject({ resume: z.string().regex(reference) })
]);

export async function POST({ request }: { request: Request }) {
  const body = query.safeParse(await request.json().catch(() => null));
  if (!body.success) error(400);
  const q = body.data;
  const sessions = 'resume' in q || 'recent' in q || !!q.path;
  try {
    const result =
      'resume' in q || 'recent' in q
        ? await discoverContinuations(request.signal, 'resume' in q ? q.resume : undefined)
        : await discoverProjects(request.signal, q.path);
    record('project.discovery', {
      sessions,
      outcome: result.status === 'stale' ? 'unavailable' : result.status
    });
    return json(result, { headers: { 'cache-control': 'no-store' } });
  } catch {
    record('project.discovery', { sessions, outcome: 'failed' }, 'warn');
    error(503, 'Couldn’t check for recent projects.');
  }
}
