import { json, error } from '@sveltejs/kit';
import {
  artifacts,
  artifactRequest,
  artifactProgress,
  progressRequest
} from '#lib/server/artifacts.ts';
import { record } from '#lib/server/diagnostics.ts';
export async function POST({ request }) {
  if (request.headers.get('x-uuli-save') !== 'artifact') error(400);
  const body = await request.json().catch(() => null);
  const progress = progressRequest.safeParse(body);
  const headers = { 'cache-control': 'private, no-store' };
  if (progress.success) {
    let ok = false;
    try {
      const result = await artifactProgress(progress.data);
      ok = true;
      return json(result, { headers });
    } catch {
      error(409, 'Artifact unavailable');
    } finally {
      if (progress.data.type === 'artifacts.continue')
        record('file.reuse', { outcome: ok ? 'ready' : 'unavailable' });
    }
  }
  const parsed = artifactRequest.safeParse(body);
  if (!parsed.success) error(400);
  try {
    return json(await artifacts(parsed.data), { headers });
  } catch {
    error(409, 'Artifact unavailable');
  }
}
