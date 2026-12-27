import { error, json, isHttpError } from '@sveltejs/kit';
import { z } from 'zod';
import {
  creations,
  creationPreview,
  promoteCreation,
  saveCreation
} from '#lib/server/creations.ts';
import { record } from '#lib/server/diagnostics.ts';

const version = z.string().regex(/^[a-f0-9]{64}$/);
const body = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), id: version }),
  z.strictObject({ action: z.literal('restore'), id: version, current: version }),
  z.strictObject({
    action: z.literal('project'),
    switchToAsk: z.literal(true).optional(),
    id: version,
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\p{C}]+$/u)
  })
]);
export async function GET({ params, url }) {
  const query = url.searchParams;
  const item = query.get('item'),
    line = query.get('line'),
    index = Number(query.get('index')),
    id = query.get('source');
  const headers = { 'cache-control': 'private, no-store' };
  if (id && !version.safeParse(id).success) error(400);
  if (id) return json(await creationPreview(params.id, id), { headers });
  const versions = await creations(params.id, item ? { item } : line ? { line, index } : undefined);
  return json({ versions }, { headers });
}
export async function POST({ params, request }) {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || request.headers.get('x-uuli-save') !== 'creation') error(400);
  const data = parsed.data;
  let ok = false;
  try {
    const result =
      data.action === 'project'
        ? await promoteCreation(params.id, data.id, data.name, data.switchToAsk)
        : await saveCreation(
            params.id,
            data.id,
            data.action === 'restore' ? data.current : undefined
          );
    ok = true;
    return json(result);
  } catch (e) {
    if (isHttpError(e)) throw e;
    error(409, 'Couldn’t save. Check file access and try again.');
  } finally {
    if (data.action === 'project') record('project.change', { action: 'create', ok });
    else record('file.reuse', { outcome: ok ? 'ready' : 'unavailable' });
  }
}
