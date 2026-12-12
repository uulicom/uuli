import { json } from '@sveltejs/kit';
import { insertInto, overlayAsk, type OverlayContext } from '#lib/server/overlay.ts';

/**
 * { action: 'draft' | 'explain' | 'ask', context, instruction? } writes;
 * { action: 'insert', bundle, text } pastes into the app the user came from and answers
 * { answer }: a `PasteResult`, or why pasting does not work here. Windows pastes in the shell
 * instead (routes/panel/paste.ts).
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    action: 'draft' | 'explain' | 'ask' | 'insert';
    context?: OverlayContext;
    instruction?: string;
    bundle?: string;
    text?: string;
  };
  if (body.action === 'insert')
    return json({ answer: await insertInto(body.bundle ?? '', body.text ?? '') });
  return json(await overlayAsk(body.action, body.context ?? {}, body.instruction));
}
