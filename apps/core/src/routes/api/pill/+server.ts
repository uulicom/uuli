import { error, json } from '@sveltejs/kit';
import type { Box } from '#lib/screen/geometry.ts';
import {
  neverPictured,
  pillAsk,
  pillLook,
  pillPresentation,
  pillSees,
  setPillSees,
  SET_UP_FIRST,
  type PillContext
} from '#lib/server/pill.ts';
import { holdEditor, finishEditor } from '#lib/server/screen/editor.ts';
import { copyDictation, pillInsert } from '#lib/server/overlay.ts';
import { dropLook, typingAccess } from '#lib/server/screen/look.ts';

/** "Let Uuli see the window when you ask": `on`, and `asked` false until the user answered once. */
export async function GET() {
  return json(await pillSees());
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function rectOf(v: unknown): Box | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  return num(o.x) && num(o.y) && num(o.width) && num(o.height) && o.width > 0 && o.height > 0
    ? { x: o.x, y: o.y, width: o.width, height: o.height }
    : undefined;
}

/**
 * The pill's page (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md):
 * - { on }: the switch.
 * - { action: 'typing-access' }: check Accessibility without focusing a field.
 * - { action: 'look', context, rect? }: one picture of the app's front window, or of `rect` (in
 *   points from the main screen's top left). Answers { look }, { need: 'switch' } or { error }.
 * - { action: 'forget', looks }: looks the user took back before asking.
 * - { action: 'draft' | 'explain' | 'ask', context, instruction?, looks? }: the answer, as the
 *   panel gives it.
 * - { action: 'insert', bundle, text }: "Put it in", on the user's click. Answers { answer }: how
 *   the paste went (`pillInsert`), or why pasting does not work here.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    on?: unknown;
    action?: unknown;
    context?: PillContext;
    instruction?: unknown;
    rect?: unknown;
    looks?: unknown;
    bundle?: unknown;
    text?: unknown;
    marks?: unknown;
    chat?: unknown;
    editor?: unknown;
    values?: unknown;
  };
  if (typeof body.on === 'boolean') {
    if (!(await setPillSees(body.on))) return json({ ok: false, error: SET_UP_FIRST });
    return json({ ok: true });
  }
  const context = body.context ?? {};
  const looks = Array.isArray(body.looks)
    ? body.looks.filter((id): id is string => typeof id === 'string')
    : [];
  if (body.action === 'presentation') {
    const instruction = typeof body.instruction === 'string' ? body.instruction : '';
    return json({ mode: await pillPresentation(instruction, looks) });
  }
  if (body.action === 'look') return json(await pillLook(context, rectOf(body.rect), body.marks));
  if (body.action === 'copy-dictation')
    return json({ copied: typeof body.text === 'string' && (await copyDictation(body.text)) });
  if (body.action === 'cursor') {
    if (!context.pid || neverPictured(context))
      return json({ error: 'Choose an editable field in another app.' });
    return json(await holdEditor('dictate', context.pid));
  }
  if (body.action === 'dictate' || body.action === 'fill' || body.action === 'cancel') {
    if (typeof body.editor !== 'string') error(400);
    return json(
      await finishEditor(body.editor, body.action, body.action === 'fill' ? body.values : body.text)
    );
  }
  if (body.action === 'typing-access') return json({ allowed: await typingAccess() });
  if (body.action === 'insert')
    return json({
      answer: await pillInsert(
        typeof body.bundle === 'string' ? body.bundle : '',
        typeof body.text === 'string' ? body.text : ''
      )
    });
  if (body.action === 'forget') {
    for (const id of looks) dropLook(id);
    return json({ ok: true });
  }
  if (
    body.action === 'draft' ||
    body.action === 'explain' ||
    body.action === 'ask' ||
    body.action === 'agent' ||
    body.action === 'form'
  ) {
    const instruction = typeof body.instruction === 'string' ? body.instruction : undefined;
    return json(
      await pillAsk(
        body.action,
        context,
        instruction,
        looks,
        typeof body.chat === 'string' ? body.chat : undefined
      )
    );
  }
  error(400, 'action: not one the pill knows');
}
