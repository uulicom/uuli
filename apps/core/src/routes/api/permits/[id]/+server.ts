import { error, json } from '@sveltejs/kit';
import { rememberPermit, answerPermit, renewPermit } from '#lib/server/ai/permits.ts';

/**
 * { allow, code }: the user's answer to one card. `allow: true` lets that tool run for the rest of
 * the chat; false is "Not now", for this call only. 404 when the card is no longer waiting or the
 * code is not the card's.
 */
export async function POST({ params, request }) {
  const body = (await request.json().catch(() => null)) as {
    renew?: unknown;
    allow?: unknown;
    remember?: unknown;
    launchScope?: unknown;
    launchIndex?: unknown;
    selection?: unknown;
    code?: unknown;
  } | null;
  if (body?.renew === true) {
    if (
      typeof body.code !== 'string' ||
      body.allow !== undefined ||
      !renewPermit(params.id, body.code)
    )
      error(404, 'That request is no longer waiting.');
    return json({ ok: true });
  }
  if (typeof body?.allow !== 'boolean') error(400, 'allow: not true or false');
  if (typeof body.code !== 'string') error(400, 'code: missing');
  if (
    body.remember !== undefined &&
    ((body.remember !== true && body.remember !== 'chat') || !body.allow)
  )
    error(400, 'Invalid permission choice.');
  const index = body.launchIndex;
  if (
    index !== undefined &&
    (typeof index !== 'number' || !Number.isSafeInteger(index) || body.remember)
  )
    error(400);
  const scope = body.launchScope;
  if (
    scope !== undefined &&
    (body.remember || !body.allow || (scope !== 'chat' && scope !== 'always'))
  )
    error(400);
  if (params.id.startsWith('handoff-')) {
    if (body.remember || index !== undefined || scope !== undefined) error(400);
    const { answerHandoff } = await import('#lib/server/workflows/proposals.ts');
    const result = await answerHandoff(params.id, body.code, body.allow, body.selection);
    if (!result) error(404, 'That request is no longer waiting.');
    if (result === 'stale')
      error(409, 'Check the project, AI connection and permissions before launching.');
    return json({ ok: true, outcome: result });
  }
  const ok = body.remember
    ? await rememberPermit(params.id, body.code, body.remember === 'chat')
    : answerPermit(params.id, body.code, body.allow, scope, index, body.selection);
  if (!ok) error(404, 'That ask is no longer waiting.');
  return json({ ok: true });
}
