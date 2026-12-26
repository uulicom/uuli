import { askTarget, bindAskChat } from './ask-provider.ts';
import { chatAccess, currentTarget, withChatTarget } from './chat-context.ts';
import { idOf } from './chat-models.ts';
// The pill over other apps: one look at the front window or each marked window.
// docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
//
// A look is two steps, so the pill can show what it saw before anything is sent: `pillLook` takes
// the picture and reads it on this Mac; `pillAsk` sends it with the question, through the panel's
// own prompt and gate (`overlay.ts`), and removes it. The switch "Let Uuli see the window when you
// ask" is checked at both steps.
import { screenSpeech, forgetSpeech } from './screen-speech.ts';
import { randomUUID } from 'node:crypto';
import type { AccessChoice } from '@uuli/contract';
import { neverPictured } from './screen/protected.ts';
import { memory } from '@uuli/memory';
import { destinations, isDestination, type Destination } from '#lib/screen/destination.ts';
import { requestedNames } from './screen/message-draft.ts';
import { moveMark, type Annotation } from '#lib/screen/annotations.ts';
import type { Box, Shot } from '#lib/screen/geometry.ts';
import { callAi } from './ai/call.ts';
import { openGate } from './gate/index.ts';
import { overlayAsk, type OverlayContext } from './overlay.ts';
import { fullTextAllowed } from './mcp-grants.ts';
import { holdEditor, finishEditor } from './screen/editor.ts';
import { desktopDev } from './homes.ts';
import {
  claimLook,
  deferLooks,
  dropLook,
  endLook,
  getLook,
  takeLook,
  markedWindows,
  type Look,
  type NoLook
} from './screen/look.ts';
export { neverPictured, neverLooksAt } from './screen/protected.ts';

/** What the shell saw, with the process to take the window's picture of. */
export interface PillContext extends OverlayContext {
  pid?: number;
}

/** A look as the pill's page holds it: where it is on the screen, never its words or its file. */
export interface PillLook extends Shot {
  id: string;
  /** How many lines of words Uuli read in it. */
  lines: number;
}

/** The most looks one ask may carry. */
export const MOST_LOOKS = 6;

const WHY: Record<Exclude<NoLook, 'blocked'>, string> = {
  denied: `In System Settings, open Privacy & Security, then Screen & System Audio Recording. Turn on ${desktopDev() ? 'Uuli Dev' : 'Uuli'} and reopen it if asked. Return to your window and try again.`,
  'no-window': 'Uuli could not find a window of that app on this screen.',
  unavailable: desktopDev()
    ? 'Uuli Dev could not load its screen helper. Check that the Xcode command line tools are installed, then try again.'
    : 'Screen capture is missing from this copy. Reinstall the Uuli Mac app or turn off Current window to ask without a picture.',
  failed: 'Uuli could not take that picture. Try again.'
};

export const NO_PASSWORD_APPS =
  'Uuli never takes a picture of a password app or of System Settings. Select the text you want help with instead.';

/** Said when a region the user marked has such an app's window in it, in front or behind. */
export const REGION_HAS_PASSWORD_APP =
  'A password app or System Settings has a window in that part of the screen, so Uuli took no picture. Close or move that window, then mark the region again.';

/** Whether the switch is on, and whether the user was ever asked. */
export async function pillSees() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const mask = !!access?.privateMode || access?.pillMaskText !== false;
  return {
    on: access?.pillSees === true && !access.privateMode,
    asked: access?.pillSees !== undefined,
    mask,
    warm: mask && access?.pillWarmText === true
  };
}

export async function setPicturePrivacy(key: 'mask' | 'warm', enabled: boolean) {
  if (!(await setUp())) return false;
  const settings = await pillSees();
  if (!settings.on || (key === 'warm' && (!settings.mask || process.platform !== 'darwin')))
    return false;
  await (
    await memory()
  ).mergeSetting(
    'access',
    key === 'mask' ? { pillMaskText: enabled, pillWarmText: false } : { pillWarmText: enabled }
  );
  return true;
}

/** Shown when the pill is asked to look before the first run's access screen was answered. */
export const SET_UP_FIRST = 'Finish setting up Uuli in its window first, then ask again.';

/** Whether the first run's access screen was answered: only then is there a choice to add to. */
async function setUp(): Promise<boolean> {
  return !!(await (await memory()).getSetting<AccessChoice>('access'))?.sources;
}

/** Saves the switch. Before setup nothing is saved: a lone switch is not an access choice. */
export async function setPillSees(on: boolean): Promise<boolean> {
  if (!(await setUp())) return false;
  await (await memory()).mergeSetting('access', { pillSees: on });
  if (!on) for (const id of exchanges.keys()) screenOpen(id, false);
  return true;
}

const asPillLook = (look: Look): PillLook => ({
  id: look.id,
  kind: look.kind,
  origin: look.origin,
  size: look.size,
  pixels: look.pixels,
  lines: look.lines.length
});

/**
 * Use the front window by default, or the windows the user marked.
 * `need: 'switch'` when the user has not said yes to looking yet; nothing is taken then.
 */
export async function pillLook(
  ctx: PillContext,
  rect?: Box,
  marks?: unknown,
  limit = MOST_LOOKS
): Promise<
  | { look: PillLook; additional?: PillLook[] }
  | { need: 'switch' }
  | { error: string; reason?: NoLook }
> {
  if (!(await setUp())) return { error: SET_UP_FIRST };
  const { on, mask } = await pillSees();
  if (!on) return { need: 'switch' };
  // Over such an app the pill looks at nothing. A region may also hold another app's window:
  // `takeLook` judges every app with a window in the look's place.
  if (neverPictured({ bundle: ctx.bundle, app: ctx.app })) return { error: NO_PASSWORD_APPS };
  if (Array.isArray(marks) && marks.length) {
    const shots = await markedWindows(
      marks,
      neverPictured,
      Math.min(limit, MOST_LOOKS),
      rect,
      mask
    );
    if (shots === 'blocked') return { error: REGION_HAS_PASSWORD_APP };
    if (shots === 'outside')
      return {
        error: 'Your marks were outside the visible windows. Point inside a window and try again.'
      };
    if (shots === 'limit')
      return { error: 'Mark up to six windows per question. Remove a window or draw again.' };
    if (typeof shots === 'string') return { error: WHY[shots], reason: shots };
    return { look: asPillLook(shots[0]), additional: shots.slice(1).map(asPillLook) };
  }
  if (!rect && !ctx.pid) return { error: WHY['no-window'] };
  const got = await takeLook(
    rect ? { rect } : { pid: ctx.pid as number },
    neverPictured,
    undefined,
    mask
  );
  if (got === 'blocked') return { error: rect ? REGION_HAS_PASSWORD_APP : NO_PASSWORD_APPS };
  if (typeof got === 'string') return { error: WHY[got], reason: got };
  return { look: asPillLook(got) };
}

// Choose a review surface from the live request alone. No page, memory,
// field labels or tools can steer this choice or supply a recipient.
export async function pillPresentation(...args: Parameters<typeof classify>) {
  const target = await askTarget().catch(() => undefined);
  if (!target) return 'agent' as const;
  return withChatTarget(target, () => classify(...args));
}
async function classify(
  instruction: string,
  ids: string[],
  allowCompose = false,
  signal?: AbortSignal
): Promise<
  | 'agent'
  | 'draft'
  | 'form'
  | 'annotate'
  | Destination
  | 'compose'
  | { mode: 'messages'; names: string[] }
> {
  const question = instruction.trim();
  if (!question || (!ids.length && !allowCompose) || ids.length > MOST_LOOKS) return 'agent';
  const looks = ids.map((id) => getLook(id));
  if (looks.some((look) => !look)) return 'agent';
  const access = chatAccess(await (await memory()).getSetting<AccessChoice>('access'));
  if (!access?.agent || (ids.length && !access.pillSees) || !(await fullTextAllowed(access)))
    return 'agent';
  const onScreen = ids.length > 0;
  const fallback = onScreen ? 'annotate' : 'agent';
  const window = looks.length === 1 && looks[0]?.kind === 'window' && !looks[0].strokes?.length;
  const gate = await openGate('panel');
  const request = await gate.seal({
    currentQuestion: question,
    system: [
      'Choose the most useful response to the user’s request in any language. They are looking at an app. Infer intent from meaning, without requiring particular words. Do not answer or perform the request.',
      'When asked to send, forward, share or prepare content for another conversation, including a picture, screenshot or part of a storyboard, choose email, messages (Apple Messages or text), slack, or whatsapp based only on the user’s request. Choose compose if the destination is unclear. This creates an editable draft only. Prefer this over draft or agent for delivery requests. Never infer a destination from a picture. Do not treat discussions about sending as a send request.',
      'Only for an explicit request to place content in Apple Messages now, return the complete list of recipients in recipients. Copy each person’s name exactly as the user said it, one per entry. Never infer an address, expand a name or include the sender. Use [] for requests to just write or preview, questions about capability, negation, alternatives, uncertain or missing recipients, and all other modes.',
      'Choose draft when they want wording to send back to someone, including an indirect request for what to say. Choose form when they want help entering their information into the open fields, including help signing up or completing registration. Both are editable previews only.',
      onScreen
        ? 'Default to annotate for questions, explanations, advice, visual searches, comparisons and follow-ups about their workspace. Drawing is optional. Choose task only when they ask for work that needs tools, personal history, other files, external research or an ongoing chat. Explaining how to do something is a screen answer. When unsure use annotate.'
        : 'Choose agent for questions and other tasks.',
      'Respect negation. Do not choose a draft or a form just because one is mentioned.'
    ],
    prompt: [question]
  });
  const result = await callAi<{ presentation: string; recipients?: unknown }>({
    ...request,
    signal,
    agent: access.agent,
    pieces: 0,
    effort: currentTarget()?.effort,
    model: currentTarget()?.model,
    ms: 15000,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['presentation', 'recipients'],
      properties: {
        recipients: { type: 'array', items: { type: 'string' } },
        presentation: {
          type: 'string',
          enum: [
            onScreen ? 'task' : 'agent',
            'draft',
            'form',
            'annotate',
            'compose',
            ...destinations
          ]
        }
      }
    }
  });
  if (!result.ok || !result.value) return fallback;
  if (allowCompose && result.value.presentation === 'messages') {
    const names = requestedNames(question, result.value.recipients);
    if (names.length) return { mode: 'messages', names };
  }
  if (isDestination(result.value.presentation) || result.value.presentation === 'compose')
    return result.value.presentation;
  if (!ids.length) return 'agent';
  if (result.value.presentation === 'task') return 'agent';
  if (result.value.presentation === 'draft') return 'draft';
  if (window && result.value.presentation === 'form') return 'form';
  return fallback;
}

// Only the open answer owns these. No pictures, OCR or provider session.
type ScreenTurn = { question: string; answer: string; narration?: string };
type Drawing = { id: number; mark: Annotation };
type Exchange = {
  profile: string;
  turns: ScreenTurn[];
  view?: string;
  drawings: Drawing[];
  next: number;
  timer?: NodeJS.Timeout;
  chat?: Promise<string>;
};
const exchanges = new Map<string, Exchange>();

export function screenOpen(id: string, open: boolean) {
  const entry = exchanges.get(id);
  if (!entry) return false;
  clearTimeout(entry.timer);
  if (!open) {
    forgetSpeech(id);
    return exchanges.delete(id);
  }
  // Reap an abandoned response if the webview goes away without closing.
  entry.timer = setTimeout(() => exchanges.delete(id), 600_000).unref();
  return true;
}

function rememberScreen(entry: Exchange) {
  const id = randomUUID();
  while (exchanges.size >= 8) screenOpen(exchanges.keys().next().value!, false);
  exchanges.set(id, entry);
  screenOpen(id, true);
  return id;
}

function screenView(pid: number | undefined, looks: Look[]) {
  const shot = looks[0];
  if (looks.length !== 1 || shot.kind !== 'window' || !shot.window || shot.window.pid !== pid)
    return undefined;
  return JSON.stringify([pid, shot.window.id, shot.size]);
}

function screenReference(entry: Exchange) {
  // Use picture units only. Keep large paths from crowding out the conversation.
  let budget = 12000;
  const marks = entry.drawings.map(({ id, mark }) => {
    const {
      bounds: [x, y, w, h],
      points,
      label,
      d,
      ...style
    } = mark;
    const detail = {
      label,
      d,
      points:
        mark.kind === 'vector'
          ? []
          : points.map((p) => ({
              x: Math.round(((p.x - x) * 1000) / w),
              y: Math.round(((p.y - y) * 1000) / h)
            }))
    };
    const length = JSON.stringify(detail).length;
    if (length > budget) return { id, ...style };
    budget -= length;
    return { id, ...style, ...detail };
  });
  const turns = [];
  let left = 12000;
  for (const turn of entry.turns.slice().reverse()) {
    if ((left -= JSON.stringify(turn).length) < 0) break;
    turns.unshift(turn);
  }
  return JSON.stringify({ turns, marks });
}

export async function continueScreen(id: string) {
  const entry = exchanges.get(id);
  if (!entry || !(await pillSees()).on) return null;
  const { chatFromScreen } = await import('./chats.ts');
  // Repeated clicks or a lost response must never duplicate the chat.
  entry.chat ??= chatFromScreen(
    entry.turns.map(({ question, answer }) => ({ question, answer })),
    entry.profile
  ).catch((error) => {
    entry.chat = undefined;
    throw error;
  });
  return entry.chat;
}

/** An ask from the pill, with the looks it took. Each look is used once and removed. */
export async function pillAsk(
  ...args: Parameters<typeof answerPill>
): ReturnType<typeof answerPill> {
  const target = await askTarget().catch(() => undefined);
  if (!target) {
    for (const id of args[3]) dropLook(id);
    return { error: 'Choose a connected AI in Heads-up display settings and try again.' };
  }
  return withChatTarget(target, () => answerPill(...args));
}

async function answerPill(
  mode: 'draft' | 'explain' | 'ask' | 'agent' | 'form' | 'annotate' | 'screen' | 'compose',
  ctx: PillContext,
  instruction: string | undefined,
  lookIds: string[],
  chat?: string,
  spoken = false,
  signal?: AbortSignal,
  previous?: string,
  scrolled = false
) {
  if (lookIds.length > MOST_LOOKS) {
    for (const id of lookIds) dropLook(id);
    return { error: 'Mark up to six windows per question.' };
  }
  const ids = lookIds;
  // Only a deferral can return the captures to this ask, with their original deadline.
  const looks = ids.flatMap((id) => claimLook(id) ?? []);
  let deferred = false;
  try {
    if (looks.length !== ids.length)
      return { error: 'That picture is gone: Uuli keeps one only a few minutes. Ask again.' };
    // The switch may have been turned off since the look was taken.
    if (looks.length && !(await pillSees()).on)
      return { error: 'Looking at the window is off. Turn it on in the pill, then ask again.' };
    const { pid: _pid, ...context } = ctx;
    if (mode === 'compose') {
      if (!instruction?.trim()) return { error: 'Please try again with a question.' };
      const draft = await overlayAsk('compose', { app: ctx.app }, instruction, looks, [], signal);
      if (
        'attachment' in draft &&
        (!(await pillSees()).on ||
          !(await fullTextAllowed(await (await memory()).getSetting<AccessChoice>('access'))))
      )
        return { error: 'Window access changed. Ask again.' };
      return draft;
    }
    if (mode === 'agent' || mode === 'form' || mode === 'annotate' || mode === 'screen') {
      const question =
        instruction?.trim() || (mode === 'form' ? 'Fill this form with my information.' : '');
      if (!question) return { error: 'Please try again with a question.' };
      const access = await (await memory()).getSetting<AccessChoice>('access');
      if ((looks.length || mode === 'form') && !(await fullTextAllowed(access)))
        return {
          error:
            'Window context requires full text access for this AI. Turn off Current window to ask without it.'
        };
      if (mode === 'annotate' || mode === 'screen') {
        if (!looks.length) return { error: 'Include the current window or mark a region first.' };
        // An already masked picture may finish the handoff, never start another one.
        if (mode === 'screen' && looks.some((look) => look.sent))
          return { error: 'Ask again with a fresh picture.' };
        const view = screenView(ctx.pid, looks);
        const entry = mode === 'annotate' && previous && view ? exchanges.get(previous) : undefined;
        const profile = idOf(currentTarget()!.agent);
        if (entry && entry.profile !== profile)
          return { error: 'Your Ask Uuli provider changed. Start a new question.' };
        const prior =
          entry && !entry.chat && entry.view === view
            ? scrolled
              ? { ...entry, drawings: [] }
              : entry
            : undefined;
        const early = spoken ? screenSpeech(signal) : undefined;
        const answer = await overlayAsk(
          mode,
          { app: ctx.app },
          question,
          looks,
          [],
          signal,
          prior ? screenReference(prior) : undefined,
          early?.event
        );
        if (
          !(await pillSees()).on ||
          !(await fullTextAllowed(await (await memory()).getSetting<AccessChoice>('access')))
        )
          return { error: 'Window access changed. Ask again.' };
        if (signal?.aborted) return { error: 'Request cancelled.' };
        if ('error' in answer) return answer;
        if (mode === 'screen' && answer.deferred) {
          deferred = deferLooks(looks);
          return deferred
            ? { deferred: true as const }
            : { error: 'That picture expired. Ask again.' };
        }
        const { x, y } = looks[0].origin;
        const retained =
          prior?.drawings
            .filter(({ id }) => !answer.remove?.includes(id))
            .map(({ id, mark }) => ({ id, mark: moveMark(mark, x, y) })) ?? [];
        const added = (answer.annotations ?? []).slice(0, 64 - retained.length);
        let next = prior?.next ?? 1;
        const drawings = [...retained, ...added.map((mark) => ({ id: next++, mark }))];
        const steps = answer.steps?.map((step) => ({
          ...step,
          through: Math.min(drawings.length, retained.length + step.through)
        }));
        const turns = [
          ...(prior?.turns ?? []),
          {
            question,
            answer: answer.text,
            narration: answer.speech
          }
        ].slice(-12);
        const exchange = rememberScreen({ profile, view, turns, drawings, next });
        early?.confirm(exchange, steps?.[0]?.speech);
        return {
          ...answer,
          exchange,
          followable: !!view,
          retained: retained.length,
          annotations: drawings.map((d) => d.mark),
          steps
        };
      }
      if (mode === 'form') {
        if (
          looks.length !== 1 ||
          looks[0].kind !== 'window' ||
          looks[0].strokes?.length ||
          !ctx.pid ||
          neverPictured(ctx)
        )
          return { error: 'Turn on Current window to preview a form.' };
        const editor = await holdEditor('form', ctx.pid);
        if (!editor.id) return editor;
        let ready = false;
        try {
          const answer = await overlayAsk(
            'form',
            { app: ctx.app },
            question,
            looks,
            editor.labels,
            signal
          );
          if ('error' in answer || !answer.values)
            return { error: 'error' in answer ? answer.error : 'No values were suggested.' };
          ready = true;
          return { ...answer, editor: editor.id, labels: editor.labels };
        } finally {
          if (!ready) await finishEditor(editor.id, 'cancel', null);
        }
      }
      if (!chat) return { error: 'Start a new chat and try again.' };
      if (!(await bindAskChat(chat, idOf(currentTarget()!.agent))))
        return { error: 'The chat no longer matches your Ask Uuli profile. Start a new question.' };
      let screenContext: string | undefined;
      let drawings: Annotation[] | undefined;
      if (looks.length) {
        const description = await overlayAsk(
          'describe',
          { app: ctx.app },
          question,
          looks,
          [],
          signal
        );
        if ('error' in description) return description;
        if (!description.text.trim())
          return { error: 'Uuli could not safely describe that window. Try a smaller region.' };
        if (!(await pillSees()).on)
          return { error: 'Window access was switched off. Your agent did not start.' };
        screenContext = description.text;
        drawings = description.annotations;
        for (const look of looks) endLook(look);
        looks.length = 0;
      }
      const { say } = await import('./chats.ts');
      const said = await say(chat, question, {
        target: currentTarget(),
        screenContext,
        spoken,
        signal
      });
      return said
        ? {
            ...(said.speech ? { speech: said.speech } : {}),
            text: said.reply.text || 'Open the chat to review the result.',
            ...(drawings?.length && (await pillSees()).on ? { annotations: drawings } : {})
          }
        : { error: 'Uuli could not start that chat.' };
    }
    return await overlayAsk(mode, context, instruction, looks, [], signal);
  } finally {
    if (!deferred) {
      for (const look of looks) endLook(look);
      for (const id of lookIds) dropLook(id);
    }
  }
}
