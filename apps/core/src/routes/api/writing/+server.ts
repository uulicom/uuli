import { looksLikeOneTimeCode, rulesFor } from '@uuli/funnel';
import { guardPiece } from '#lib/server/writing/guard.ts';
import { json } from '@sveltejs/kit';
import { refreshCorpus } from '#lib/server/writing/corpus.ts';
import {
  addCorrection,
  editGuide,
  notLikeMe,
  removeCorrection,
  writeGuide
} from '#lib/server/writing/guide.ts';
import { isRegister } from '#lib/server/writing/register.ts';
import { setStudy, writingStatus } from '#lib/server/writing/study.ts';

/**
 * Your voice: whether Uuli may study how you write, how many of your pieces it keeps by
 * register and source (never their text), the voice guide with your edits, and your
 * corrections and "Not like me" notes.
 */
export async function GET() {
  return json(await writingStatus());
}

/**
 * { action, ... }:
 * - study { on }: "Let my AI study how I write". On reads, measures and writes the guide in the
 *   background; off forgets the corpus, the numbers and the AI's guide.
 * - refresh: read what is new now. rewrite: have your AI write the guide again.
 * - correct { kind: me | never | note, text, register? }: "that's me", "never say that", a note.
 * - uncorrect { id }: remove a correction or a "Not like me" note.
 * - edit { part: register | overall, text }: your own words for that part of the guide (empty
 *   text goes back to the AI's).
 * - not-like-me { what, request?, draft?, register? }: a draft did not sound like you, and why.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    action?: string;
    on?: boolean;
    kind?: string;
    text?: string;
    register?: string;
    part?: string;
    id?: string;
    what?: string;
    request?: string;
    draft?: string;
  };
  if (
    ['edit', 'correct', 'not-like-me'].includes(body.action ?? '') &&
    [body.text, body.what, body.request, body.draft].some(
      (line) =>
        typeof line === 'string' &&
        (looksLikeOneTimeCode(line) || guardPiece(line, rulesFor('writing', [])))
    )
  )
    return json(
      {
        ok: false,
        error: 'This contains a secret or sign-in code. Remove it to save your writing preference.'
      },
      { status: 422 }
    );
  const register = isRegister(body.register) ? body.register : undefined;
  switch (body.action) {
    case 'study':
      await setStudy(!!body.on);
      break;
    case 'refresh':
      await refreshCorpus();
      break;
    case 'rewrite': {
      const written = !!(await writeGuide());
      return json({ ok: true, written, status: await writingStatus() });
    }
    case 'correct': {
      const kind = body.kind === 'me' || body.kind === 'never' ? body.kind : 'note';
      if (!body.text?.trim()) return json({ ok: false }, { status: 400 });
      await addCorrection(kind, body.text, register);
      break;
    }
    case 'uncorrect':
      if (!body.id) return json({ ok: false }, { status: 400 });
      await removeCorrection(body.id);
      break;
    case 'edit': {
      const part = body.part === 'overall' ? 'overall' : isRegister(body.part) ? body.part : null;
      if (!part) return json({ ok: false }, { status: 400 });
      await editGuide(part, body.text ?? '');
      break;
    }
    case 'not-like-me': {
      if (!body.what?.trim()) return json({ ok: false }, { status: 400 });
      const r = await notLikeMe({
        what: body.what,
        request: body.request,
        draft: body.draft,
        register
      });
      return json({ ...r, status: await writingStatus() });
    }
    default:
      return json({ ok: false }, { status: 400 });
  }
  return json({ ok: true, status: await writingStatus() });
}
