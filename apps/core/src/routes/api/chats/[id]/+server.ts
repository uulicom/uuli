import { macDesktop, accountDesktop } from '#lib/server/homes.ts';
import { csvBlocks } from '#lib/chats/csv.ts';
import { saveChatCsv } from '#lib/server/drafts.ts';
import { logApproval, restorePreviewDecisions } from '#lib/server/approval-history.ts';
import { chatTarget } from '#lib/server/chat-models.ts';
import { withChatTarget } from '#lib/server/chat-context.ts';
import { notices, type Notice } from '#lib/chats/card-notices.ts';
import { keepCardAction } from '#lib/server/chat-actions.ts';
import { saveChatLine } from '#lib/server/truth/chat-line-saves.ts';
import { attachedImages } from '#lib/server/chat-media.ts';
import { withAttachments } from '#lib/server/chat-attachments.ts';
import { record } from '#lib/server/diagnostics.ts';
import { DRAFT_CHARS } from '#lib/draft-cards.ts';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import {
  chatListChanged,
  touchEmptyChat,
  compactContext,
  deleteChat,
  editChatDraft,
  saveChatExcerpt,
  dismissChatOffers,
  getChat,
  liveFileSets,
  restoreReaction,
  say,
  sendNow,
  undoQueued,
  stopAnswer,
  takeBackReaction,
  tryAgain,
  answerReadAsk,
  continueTurn,
  waiting,
  type Said
} from '#lib/server/chats.ts';
import { codeFor, setsOf, setView, type ChangeSet } from '#lib/server/live/changes.ts';
import { moveToo } from '#lib/server/live/list.ts';
import { pressPage } from '#lib/server/live/pages.ts';
import { unnote } from '#lib/server/noted.ts';
import { markPrivate, renameChat } from '#lib/server/chat-privacy.ts';

const teamMessage = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(16000)
    .refine((s) => !s.includes('\0')),
  team: z.strictObject({
    run: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[a-zA-Z0-9_-]+$/),
    nonce: z.uuid().toLowerCase()
  })
});

function reviewCard(set: ChangeSet) {
  return {
    ...setView(set),
    ...(set.items.some((i) => i.state === 'waiting') ? { code: codeFor(set) } : {})
  };
}

/**
 * Each answer with what its own turn changed on the Mac (`sets`, as the page shows a set), so the
 * page draws an answer's change cards from the read that gives the answer, never from a second
 * read. A set with changes waiting carries the one-time Apply code, as the work read gives it.
 * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
 */
function withSets<M extends { id: string; role: string }>(chat: string, messages: M[]) {
  const by = new Map<string, ChangeSet[]>();
  for (const s of setsOf(chat)) if (s.message) by.set(s.message, [...(by.get(s.message) ?? []), s]);
  return messages.map((m) => {
    const sets = m.role === 'uuli' ? (by.get(m.id) ?? []) : [];
    if (!sets.length) return m;
    return { ...m, sets: sets.map(reviewCard) };
  });
}

/** The open conversation shows each answer with its own change sets. */
const withAnswerSets = (chat: string, said: Said): Said => ({
  ...said,
  reply: withSets(chat, [said.reply])[0]
});

export async function GET({ params }) {
  const answering = waiting(params.id).thinking;
  let found = await getChat(params.id);
  if (!found) error(404);
  await restorePreviewDecisions(params.id, found.messages).catch(() => {
    console.error('Uuli could not display older preview approvals.');
  });
  const images = found.messages.some((m) => m.role === 'you' && m.trail?.hasFiles)
    ? await attachedImages(params.id)
    : undefined;
  // The answer may have landed while we read the chat and restored approvals.
  if (answering && !waiting(params.id).thinking) {
    found = await getChat(params.id);
    if (!found) error(404);
  }
  const messages = withSets(params.id, found.messages);
  return json({
    ...found,
    messages: images?.size
      ? messages.map((m) => (images.has(m.id) ? { ...m, attachedImages: images.get(m.id) } : m))
      : messages,
    liveSets: liveFileSets(params.id).map(reviewCard),
    ...waiting(params.id)
  });
}

/**
 * With Prefer: respond-async, a text or attachment send returns 202 and the saved line id.
 * The dashboard gets the reply through the same history and progress reads as a reopened chat.
 * { text, now? }: the answer comes back when the user's AI has written it, as `reply` with the
 * change sets of its turn, and `learned`, the lines its turn kept about the user (empty when it kept none, and on every line of
 * a turn but its last). While Uuli is answering, the line waits its turn, or with `now` joins the
 * answer being written. A turn Uuli could not answer comes back the same way, as a `reply` with
 * `failed` set; 404 means the chat is gone, and 500 that the turn could not be kept at all.
 * { sendNow: true }: what waits joins the answer being written.
 * { takeBack: line }: Uuli's reaction comes off that line, and Uuli learns from it.
 * { restore: { line, emoji } }: Undo of a take-back.
 * { unnote: { line, id } }: Undo of what Uuli noted from that line.
 * { moveToo: { line, id } }: Move on a "Move this too?" card under that line: the item moves with
 * its event, with its own card and Undo (`moveToo`); or Read it on a page card, which reads the page
 * now (`pressPage`). `{ ok, text }` or `{ ok: false, why }`.
 * { again: answer }: Try again on the chat's last answer, which went wrong: its lines are
 * answered again, and what that try already kept is never kept twice. 409 while the chat is
 * answering; 404 when there is no such failed answer.
 * { readFolder: { answer, path, yes } }: the user's answer to "Let Uuli read <folder>?" under that
 * answer. Yes adds the folder; when the answer is the chat's last line it is then asked again and
 * the new answer comes back as `reply`. `{ ok, again }`, or `{ ok: false, message }` when Uuli
 * cannot add it; 404 when the answer offers no such folder.
 * docs/decisions/2026-12-10_a-chat-offers-the-folder-it-could-not-read.md
 * { titlePrivate: boolean | null }: from the chat's menu, true shows it as "Private chat, <day>" in
 * every list, false shows its title even when a rule names it, null lets the rules decide again
 * (`chat-privacy.ts`).
 */
export async function POST({ params, request }) {
  // A long answer and each follow-up used to occupy a connection apiece, blocking history
  // and Stop. Race outside withAttachments so files stay available until the turn finishes.
  async function submit(
    start: (accepted?: (line: string) => void) => Promise<Said | null>,
    missing?: 404
  ) {
    const receipt = Promise.withResolvers<string>();
    const background = request.headers.get('prefer') === 'respond-async';
    const complete = start(background ? receipt.resolve : undefined);
    const result = await (background ? Promise.race([receipt.promise, complete]) : complete);
    if (typeof result === 'string') return json({ accepted: result }, { status: 202 });
    if (!result) error(missing ?? ((await getChat(params.id)) ? 500 : 404));
    return json(withAnswerSets(params.id, result));
  }
  if (macDesktop() || accountDesktop()) {
    const action = request.headers.get('x-uuli-composer');
    if (action === 'warm') {
      const target = await chatTarget(params.id);
      if (target?.agent.cli === 'claude' && target.mode !== 'plan' && (await getChat(params.id))) {
        const { prepareClaudeChat } = await import('#lib/server/ai/call.ts');
        const { CHAT_SCHEMA } = await import('#lib/server/ask.ts');
        await prepareClaudeChat(
          params.id,
          target.agent,
          JSON.stringify(CHAT_SCHEMA),
          target.model,
          target.effort
        );
      }
      return json({ ok: true });
    }
    if (import.meta.env?.DEV && action === 'visible') {
      const { phase, ms } = await request.json();
      if (
        !['text', 'draft', 'complete'].includes(phase) ||
        !Number.isSafeInteger(ms) ||
        ms < 0 ||
        ms > 86400000
      )
        error(400);
      record('chat.visible', { phase, ms });
      return json({ ok: true });
    }
  }
  if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
    const target = await chatTarget(params.id);
    return submit((onAccepted) =>
      withChatTarget(target, () =>
        withAttachments(request, (text, now, attachments) =>
          say(params.id, text, { now, attachments, target, onAccepted, autoTitle: true })
        )
      )
    );
  }
  const body = (await request.json()) as {
    team?: unknown;
    review?: unknown;
    text?: string;
    now?: boolean;
    dismissOffers?: { line: string; indices: number[] };
    notice?: { line: string; kind: Notice; index: number; key: string };
    saveCsv?: { line: string; index: number };
    saveLine?: { line?: unknown; update?: unknown; kind?: unknown; undo?: unknown; edit?: unknown };
    compact?: { answer?: unknown; focus?: unknown };
    sendNow?: boolean;
    undoQueued?: string;
    stopLine?: string;
    saveExcerpt?: { line: string; text: string };
    editDraft?: { line: string; n: number; previous: string; text: string };
    takeBack?: string;
    restore?: { line?: string; emoji?: string };
    unnote?: { line?: string; id?: string };
    moveToo?: { line?: string; id?: string; pages?: unknown };
    again?: string;
    readFolder?: { answer?: unknown; path?: unknown; yes?: unknown; continue?: unknown };
    titlePrivate?: unknown;
    rename?: unknown;
    viewingPlaceholder?: boolean;
  };
  if (body.team !== undefined) {
    const parsed = teamMessage.safeParse(body);
    if (!parsed.success || request.headers.get('prefer') !== 'respond-async') error(400);
    const { text, team } = parsed.data;
    return submit((onAccepted) => say(params.id, text, { team, onAccepted }));
  }
  if (body.viewingPlaceholder === true) {
    await touchEmptyChat(params.id);
    return json({ ok: true });
  }
  if (body.saveCsv) {
    const { line, index } = body.saveCsv;
    if (
      request.headers.get('x-uuli-save') !== 'csv' ||
      typeof line !== 'string' ||
      !Number.isSafeInteger(index) ||
      index < 0
    )
      error(400);
    const answer = (await getChat(params.id))?.messages.find(
      (m) => m.id === line && m.role === 'uuli' && !m.failed
    );
    if (!answer) error(404);
    const text = csvBlocks(answer.text)[index];
    if (!text) error(409);
    const name = await saveChatCsv(text);
    if (!name) error(403);
    return json({ name });
  }
  if (body.compact !== undefined) {
    const { answer, focus = '' } = body.compact ?? {};
    if (
      typeof answer !== 'string' ||
      !answer ||
      answer.length > 64 ||
      typeof focus !== 'string' ||
      focus.length > 4000
    )
      error(400);
    if (!(await compactContext(params.id, answer, focus.trim(), request.signal))) error(409);
    return json({ ok: true });
  }
  if (body.dismissOffers) {
    await dismissChatOffers(params.id, body.dismissOffers.line, body.dismissOffers.indices);
    return json({ ok: true });
  }
  if (body.notice) {
    const { line, kind, index, key } = body.notice;
    if (
      typeof line !== 'string' ||
      typeof kind !== 'string' ||
      !Object.hasOwn(notices, kind) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > 1000 ||
      typeof key !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(key)
    )
      error(400);
    const saved = await keepCardAction(
      params.id,
      line,
      kind + ':' + index + ':' + key,
      notices[kind]
    );
    if (!saved) error(409);
    return json({ ok: true });
  }
  if (body.saveLine) {
    const { line, update, kind, undo, edit } = body.saveLine;
    if (
      typeof line !== 'string' ||
      (update !== undefined && (typeof update !== 'string' || !update || update.length > 64)) ||
      (kind !== 'savedNote' && kind !== 'savedTask') ||
      (undo !== undefined && typeof undo !== 'string') ||
      (edit !== undefined && typeof edit !== 'string')
    )
      error(400, 'Invalid chat action.');
    const result = await saveChatLine(params.id, { line, update, kind, undo, edit });
    if (!result) error(409, 'Check this message and try again.');
    return json(result);
  }
  if (body.readFolder) {
    const { answer, path, yes } = body.readFolder;
    if (typeof answer !== 'string' || typeof path !== 'string' || typeof yes !== 'boolean')
      error(400, 'answer, path and yes expected');
    const done = await answerReadAsk(params.id, answer, path, yes);
    if (!done) error(404);
    if (done.ok)
      await logApproval(params.id, 'read-folder', yes ? 'allowed' : 'declined', 'always');
    if (!done.ok || !done.again) return json(done);
    const again =
      body.readFolder.continue === true &&
      (await continueTurn(params.id, answer, 'The user granted access to the requested folder.'));
    return json({ ok: true, again });
  }
  if (body.rename !== undefined) {
    try {
      if (typeof body.rename !== 'string') error(400);
      const title = body.rename.replace(/\s+/g, ' ').trim();
      if (!title || title.length > 120 || title.includes('\0'))
        error(400, 'Choose a name up to 120 characters.');
      if (!(await renameChat(params.id, title))) error(404);
      chatListChanged();
      record('chat.rename', { outcome: 'saved' });
      return json({ ok: true });
    } catch (e) {
      record('chat.rename', { outcome: 'failed' }, 'warn');
      throw e;
    }
  }
  if (typeof body.titlePrivate === 'boolean' || body.titlePrivate === null) {
    if (!(await markPrivate(params.id, body.titlePrivate))) error(404);
    return json({ ok: true });
  }
  if (body.saveExcerpt) {
    const { line, text } = body.saveExcerpt;
    if (
      typeof line !== 'string' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > DRAFT_CHARS ||
      text.includes('\0')
    )
      error(400);
    try {
      if (!(await saveChatExcerpt(params.id, line, text))) error(409);
      record('chat.excerpt', { outcome: 'saved' });
    } catch (e) {
      record('chat.excerpt', { outcome: 'failed' }, 'warn');
      throw e;
    }
    return json({ ok: true });
  }
  if (body.editDraft) {
    const { line, n, previous, text } = body.editDraft;
    if (
      typeof line !== 'string' ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      typeof previous !== 'string' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > DRAFT_CHARS
    )
      error(400);
    if (!(await editChatDraft(params.id, line, n, previous, text))) error(409);
    await keepCardAction(
      params.id,
      line,
      crypto.randomUUID(),
      'You saved edits to the draft in chat.'
    );
    return json({ ok: true });
  }
  if (typeof body.stopLine === 'string') return json({ ok: stopAnswer(params.id, body.stopLine) });
  if (typeof body.undoQueued === 'string')
    return json({ ok: await undoQueued(params.id, body.undoQueued) });
  if (body.sendNow) return json({ ok: sendNow(params.id) });
  if (typeof body.takeBack === 'string')
    return json(await takeBackReaction(params.id, body.takeBack));
  if (body.restore) {
    const { line, emoji } = body.restore;
    if (typeof line !== 'string' || typeof emoji !== 'string')
      error(400, 'line and emoji expected');
    return json({ ok: await restoreReaction(params.id, line, emoji) });
  }
  if (body.unnote) {
    const { line, id } = body.unnote;
    if (typeof line !== 'string' || typeof id !== 'string') error(400, 'line and id expected');
    return json({ ok: await unnote(params.id, line, id) });
  }
  if (body.moveToo) {
    const { line, id } = body.moveToo;
    if (typeof line !== 'string' || typeof id !== 'string') error(400, 'line and id expected');
    const pages = body.moveToo.pages;
    if (pages !== undefined && pages !== 'chat' && pages !== 'always') error(400);
    const page = await pressPage(params.id, line, id, new Date(), pages);
    if (pages && !page) error(409);
    return json(page ?? (await moveToo(params.id, line, id)));
  }
  if (typeof body.again === 'string') {
    const answer = body.again;
    return submit(async (onAccepted) => {
      const said = await tryAgain(params.id, answer, onAccepted);
      if (said === 'busy') error(409, 'Uuli is answering this chat');
      return said;
    }, 404);
  }
  if (body.review) {
    const { selectedFeedback } = await import('#lib/server/live/review-feedback.ts');
    const selection = await selectedFeedback(params.id, body.review).catch(() => null);
    if (!selection) error(409, 'The review changed. Choose the items again.');
    return submit((onAccepted) =>
      say(params.id, selection.text, {
        onAccepted,
        reviewContext: { session: selection.session, body: selection.body }
      })
    );
  }
  if (!body.text?.trim()) error(400);
  const text = body.text.trim();
  return submit((onAccepted) =>
    say(params.id, text, { now: body.now === true, onAccepted, autoTitle: true })
  );
}

export async function PATCH({ params, request }) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) error(415);
  const body = z
    .union([
      z.strictObject({ discoverable: z.boolean() }),
      z.strictObject({ reads: z.boolean() }),
      z.strictObject({
        purpose: z
          .string()
          .trim()
          .max(160)
          .regex(/^[^\p{Cc}\p{Cf}]*$/u)
      }),
      z.strictObject({
        ticket: z.uuid(),
        decision: z.enum(['once', 'deny', 'ongoing', 'stop', 'revoke', 'retry'])
      }),
      z.strictObject({}).transform(() => undefined)
    ])
    .safeParse(await request.json());
  if (!body.success) error(400);
  const { inbox } = await import('#lib/server/coordination.ts');
  return json(await inbox(params.id, body.data));
}
export async function DELETE({ params }) {
  await deleteChat(params.id);
  return json({ ok: true });
}
