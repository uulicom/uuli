import { available } from '@uuli/platform';
import { error, json } from '@sveltejs/kit';
import { approveSend, editReady, setReady, undoSend } from '#lib/server/ready/index.ts';

/**
 * One ready reply. { action: 'send', text?, checked? }: the user approved this one send, with
 * their edits; it goes in 10 seconds unless undone. { action: 'undo' } during those 10 seconds.
 * { action: 'dismiss' } (Not now) or { action: 'copied', text? } (they send it themselves).
 * { action: 'edit', text }: their edit, kept until they send or copy it.
 */
export async function POST({ params, request }) {
  const body = (await request.json()) as {
    action?: unknown;
    text?: unknown;
    checked?: unknown;
    previous?: unknown;
  };
  const text = typeof body.text === 'string' ? body.text : undefined;
  switch (body.action) {
    case 'send':
      if (!available('send-message')) return json({ ok: false, why: 'copy-only' });
      return json(await approveSend(params.id, text, body.checked === true));
    case 'undo':
      return json({ ok: await undoSend(params.id) });
    case 'edit': {
      const ready =
        text === undefined
          ? null
          : await editReady(
              params.id,
              text,
              typeof body.previous === 'string' ? body.previous : undefined
            );
      if (!ready) error(409, 'not kept: the reply is gone, on its way or empty');
      return json({ ok: true, ready });
    }
    case 'dismiss':
    case 'copied':
      return json({
        ok: true,
        ...(await setReady(params.id, body.action === 'dismiss' ? 'dismissed' : 'copied', text))
      });
    default:
      error(400, 'action: not one of send, undo, dismiss, copied, edit');
  }
}
