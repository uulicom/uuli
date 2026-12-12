import { json } from '@sveltejs/kit';
import type { Approval } from '#lib/organize/types.ts';
import { applyGroup } from '#lib/server/organize/apply.ts';

/** The body is an approval only when every field is there and of its kind, with at least one file. */
function approval(body: unknown): Approval | null {
  if (typeof body !== 'object' || body === null) return null;
  const { planId, groupId, action, fileIds } = body as Record<string, unknown>;
  if (typeof planId !== 'string' || typeof groupId !== 'string') return null;
  if (action !== 'move' && action !== 'trash') return null;
  if (!Array.isArray(fileIds) || fileIds.length === 0) return null;
  if (!fileIds.every((id): id is string => typeof id === 'string')) return null;
  return { planId, groupId, action, fileIds };
}

/** The person said yes to one group: move the files they saw, or put them in the Trash through Finder. */
export async function POST({ request }) {
  const req = approval(await request.json().catch(() => null));
  if (!req)
    return json(
      { ok: false, message: 'Pick a group and an action.', done: 0, bytes: 0, skipped: [] },
      { status: 400 }
    );
  return json(await applyGroup(req));
}
