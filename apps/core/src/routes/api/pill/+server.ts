import { askSettings, saveAskSettings } from '#lib/server/ask-provider.ts';
import { modelStore } from '#lib/server/model-packs.ts';
import { voiceControl } from '#lib/server/homes.ts';
import { launchDecision, launchRequest } from '#lib/screen/launch.ts';
import {
  selectedSpeechModel,
  SpeechDownloading,
  speechProgress
} from '#lib/server/ai/dictation-models.ts';
import { decideLaunch, setMemoryPressure, prepareDecision, prepareSpeech } from '@uuli/models';
import { messageThreads, requestedNames } from '#lib/server/screen/message-draft.ts';
import { record, scope } from '#lib/server/diagnostics.ts';
import { traceLaunch } from '#lib/server/launch-trace.ts';
import type { Fields } from '#lib/server/diagnostic-events.ts';
import { error, json } from '@sveltejs/kit';
import type { Box } from '#lib/screen/geometry.ts';
import {
  MOST_LOOKS,
  continueScreen,
  screenOpen,
  neverPictured,
  pillAsk,
  pillLook,
  pillPresentation,
  pillSees,
  setPicturePrivacy,
  setPillSees,
  SET_UP_FIRST,
  type PillContext
} from '#lib/server/pill.ts';
import { holdEditor, finishEditor } from '#lib/server/screen/editor.ts';
import { copyDictation, pillInsert } from '#lib/server/overlay.ts';
import {
  hudLook,
  dropLook,
  typingAccess,
  prepareVision,
  stopVisionWarmup
} from '#lib/server/screen/look.ts';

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

type Action = Fields<'pill.action'>;

function editorOutcome(result: Awaited<ReturnType<typeof finishEditor>>): Action['reason'] {
  if ('reason' in result && (result.reason === 'denied' || result.reason === 'moved'))
    return result.reason;
  if ('error' in result) return 'unverified';
  if ('filled' in result && !result.filled) return 'failed';
  return 'ok';
}

function insertOutcome(answer: Awaited<ReturnType<typeof pillInsert>>): Action['reason'] {
  if (answer === 'pasted') return 'ok';
  if (answer === 'denied' || answer === 'automation') return 'denied';
  if (answer === 'moved-on') return 'moved';
  return answer === 'failed' ? 'failed' : 'unavailable';
}

/**
 * The pill's page (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md):
 * - { on }: the switch.
 * - { action: 'typing-access' }: check Accessibility without focusing a field.
 * - { action: 'look', context, rect? }: one picture of the app's front window, or of `rect` (in
 *   points from the main screen's top left). Answers { look }, { need: 'switch' } or { error }.
 * - { action: 'screen', instruction, looks }: answer directly or defer to the words-only choice.
 * - { action: 'annotate', instruction, looks }: a masked picture answer with drawing data.
 * - { action: 'forget', looks }: looks the user took back before asking.
 * - { action: 'draft' | 'explain' | 'ask', context, instruction?, looks? }: the answer, as the
 *   panel gives it.
 * - { action: 'insert', bundle, text }: "Put it in", on the user's click. Answers { answer }: how
 *   the paste went (`pillInsert`), or why pasting does not work here.
 */
export async function POST({ request }) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  function report(action: Action['action'], reason: Action['reason'], looks?: number) {
    record(
      'pill.action',
      { action, reason, ms: elapsed(), looks },
      reason === 'failed'
        ? 'error'
        : ['denied', 'unavailable', 'moved', 'blocked', 'unverified'].includes(reason)
          ? 'warn'
          : 'info'
    );
  }
  const body = (await request.json()) as {
    key?: unknown;
    enabled?: unknown;
    on?: unknown;
    action?: unknown;
    profile?: unknown;
    effort?: unknown;
    pressure?: unknown;
    context?: PillContext;
    instruction?: unknown;
    names?: unknown;
    rect?: unknown;
    looks?: unknown;
    bundle?: unknown;
    text?: unknown;
    marks?: unknown;
    picture?: unknown;
    windows?: unknown;
    chat?: unknown;
    exchange?: unknown;
    scrolled?: unknown;
    spoken?: unknown;
    editor?: unknown;
    values?: unknown;
  };
  if (body.action === 'providers') return json(await askSettings());
  if (body.action === 'set-provider')
    return json({ ok: await saveAskSettings(body.profile, body.effort) });
  function warmVision() {
    void prepareVision().then((reason) => {
      if (reason)
        record('pill.vision', { reason, ms: elapsed() }, reason === 'failed' ? 'warn' : 'info');
    });
  }
  async function syncVision() {
    const { on, mask, warm } = await pillSees();
    if (on && mask && warm) warmVision();
    else stopVisionWarmup();
  }
  if (body.action === 'picture-privacy') {
    if ((body.key !== 'mask' && body.key !== 'warm') || typeof body.enabled !== 'boolean')
      error(400);
    if (!(await setPicturePrivacy(body.key, body.enabled)))
      return json({ ok: false, error: 'Check your HUD settings and try again.' });
    await syncVision();
    return json({ ok: true });
  }
  if (body.action === 'prepare-vision') {
    await syncVision();
    return json({ ok: true });
  }
  if (typeof body.on === 'boolean') {
    if (!(await setPillSees(body.on))) return json({ ok: false, error: SET_UP_FIRST });
    await syncVision();
    return json({ ok: true });
  }
  const context = body.context ?? {};
  const looks = Array.isArray(body.looks)
    ? body.looks.filter((id): id is string => typeof id === 'string')
    : [];
  if (body.action === 'speech-progress') return json(await speechProgress());
  if (body.action === 'prepare-speech') {
    try {
      await prepareSpeech(await selectedSpeechModel());
      record('voice.model', { reason: 'prepared', ms: elapsed() });
      return json({ ready: true });
    } catch (error) {
      if (error instanceof SpeechDownloading) {
        record('voice.model', { reason: 'downloading', ms: elapsed() });
        return json(error.status(), { status: 202 });
      }
      record('voice.model', { reason: 'failed', ms: elapsed() }, 'warn');
      return json({ ready: false });
    }
  }
  if (body.action === 'memory-pressure') {
    const { pressure } = body;
    if (pressure !== 'normal' && pressure !== 'warning' && pressure !== 'critical')
      error(400, 'Invalid memory pressure');
    if (pressure !== 'normal') stopVisionWarmup();
    setMemoryPressure(pressure);
    record('voice.model', { reason: pressure, ms: elapsed() });
    return json({ ok: true });
  }
  if (voiceControl()) {
    if (body.action === 'prepare-decision') {
      try {
        const store = modelStore();
        if (store) {
          void store
            .ensure('decima')
            .then(() => prepareDecision())
            .catch(() => {});
          return json({ ready: store.status('decima').ready });
        }
        return json({ ready: prepareDecision() });
      } catch {
        return json({ ready: false });
      }
    }
    if (import.meta.env?.DEV && (body.action === 'launch-miss' || body.action === 'window-test')) {
      if (typeof body.instruction === 'string' && !looks.length && !body.marks)
        traceLaunch(
          body.instruction,
          body.action === 'window-test' ? 'window' : 'ask',
          null,
          scope()?.request
        );
      return json({ ok: true });
    }
    if (body.action === 'launch') {
      const request =
        typeof body.instruction === 'string' && !looks.length && !body.marks
          ? launchRequest(body.instruction)
          : null;
      if (!request) {
        report('launch', 'blocked');
        return json({ decision: 'blocked' });
      }
      // Never queue a spoken action behind a network transfer. A new hold
      // after installation gets a new native permission and window snapshot.
      const store = modelStore();
      if (store && !store.status('decima').ready) {
        if (!store.status('decima').busy) {
          report('launch', 'unavailable');
          return json({ decision: 'unavailable' });
        }
        const { bytes, total } = store.status('decima');
        return json({ decision: 'downloading', bytes, total });
      }
      const score = await decideLaunch(request.intent).catch(() => null);
      const decision = launchDecision(score);
      if (import.meta.env?.DEV && typeof body.instruction === 'string')
        traceLaunch(body.instruction, decision, score, scope()?.request);
      report(
        'launch',
        decision === 'open' ? 'ok' : decision === 'uncertain' ? 'blocked' : 'unavailable'
      );
      return json({ decision });
    }
  }
  if (body.action === 'keep-screen' || body.action === 'forget-screen') {
    if (typeof body.exchange !== 'string') error(400);
    return json({ ok: screenOpen(body.exchange, body.action === 'keep-screen') });
  }
  if (body.action === 'continue-screen') {
    if (typeof body.exchange !== 'string') error(400);
    const chat = await continueScreen(body.exchange);
    return json(
      chat
        ? { chat }
        : {
            error:
              'This screen conversation expired or screen access is off. Ask again to start a chat.'
          }
    );
  }
  if (body.action === 'check-draft') {
    const text = body.text;
    return json({
      ok:
        typeof text === 'string' &&
        !!text.trim() &&
        Buffer.byteLength(text) <= 64000 &&
        !text.includes('\0')
    });
  }
  if (body.action === 'presentation') {
    const instruction = typeof body.instruction === 'string' ? body.instruction : '';
    const choice = await pillPresentation(instruction, looks, true, request.signal);
    const mode = typeof choice === 'string' ? choice : choice.mode;
    report(
      'presentation',
      mode === 'agent' || mode === 'draft' || mode === 'form' || mode === 'annotate'
        ? mode
        : 'compose',
      Math.min(looks.length, MOST_LOOKS)
    );
    return json(typeof choice === 'string' ? { mode: choice } : choice);
  }
  if (body.action === 'message-threads') {
    const question = typeof body.instruction === 'string' ? body.instruction : '';
    const names = requestedNames(question, body.names);
    if (!names.length) error(400);
    return json(await messageThreads(names, body.spoken === true));
  }
  if (body.action === 'hud-annotate') {
    if (typeof body.instruction !== 'string' || !body.instruction.trim() || looks.length)
      error(400);
    const { on, mask } = await pillSees();
    if (!on) return json({ error: 'Window capture is off. Turn it on to include a picture.' });
    const group = body.windows ?? [{ picture: body.picture, marks: body.marks }];
    if (!Array.isArray(group) || !group.length || group.length > MOST_LOOKS) error(400);
    try {
      for (const frame of group) {
        const id = await hudLook(frame.picture, frame.marks, request.signal, looks.length, mask);
        if (!id) break;
        looks.push(id);
      }
    } catch {
      // Never record pixels or OCR errors.
    }
    const complete = looks.length === group.length && !request.signal.aborted;
    if (!complete) for (const id of looks) dropLook(id);
    record(
      'pill.capture',
      {
        region: false,
        annotated: group.some((frame) => Array.isArray(frame?.marks) && frame.marks.length > 0),
        ms: elapsed(),
        reason: complete ? 'ok' : 'failed'
      },
      complete ? 'info' : 'error'
    );
    if (!complete)
      return json({
        error: !mask
          ? 'Uuli couldn’t prepare the picture. Nothing was sent. Try again.'
          : 'Uuli couldn’t check every picture for private text. Nothing was sent. Try again.'
      });
    body.action = 'annotate';
  }
  if (body.action === 'look') {
    const rect = rectOf(body.rect);
    const annotated = Array.isArray(body.marks) && body.marks.length > 0;
    let reason: Fields<'pill.capture'>['reason'] = 'failed';
    try {
      const result = await pillLook(context, rect, body.marks, MOST_LOOKS - looks.length);
      reason = 'look' in result ? 'ok' : 'need' in result ? 'switch' : (result.reason ?? 'blocked');
      return json(result);
    } finally {
      record(
        'pill.capture',
        { region: !!rect, annotated, ms: elapsed(), reason },
        reason === 'failed' ? 'error' : reason === 'ok' ? 'info' : 'warn'
      );
    }
  }
  if (body.action === 'copy-dictation') {
    const copied = typeof body.text === 'string' && (await copyDictation(body.text));
    report(body.action, copied ? 'ok' : 'failed');
    return json({ copied });
  }
  if (body.action === 'cursor') {
    if (!context.pid || neverPictured(context)) {
      report(body.action, 'blocked');
      return json({ error: 'Choose an editable field in another app.' });
    }
    const editor = await holdEditor('dictate', context.pid);
    report(body.action, editor.id ? 'ok' : editor.reason === 'denied' ? 'denied' : 'unavailable');
    return json(editor);
  }
  if (body.action === 'dictate' || body.action === 'fill' || body.action === 'cancel') {
    if (typeof body.editor !== 'string') error(400);
    const result = await finishEditor(
      body.editor,
      body.action,
      body.action === 'fill' ? body.values : body.text
    );
    report(body.action, editorOutcome(result));
    return json(result);
  }
  if (body.action === 'typing-access') {
    const allowed = await typingAccess();
    report(body.action, allowed === null ? 'unavailable' : allowed ? 'ok' : 'denied');
    return json({ allowed });
  }
  if (body.action === 'insert') {
    const answer = await pillInsert(
      typeof body.bundle === 'string' ? body.bundle : '',
      typeof body.text === 'string' ? body.text : ''
    );
    report(body.action, insertOutcome(answer));
    return json({ answer });
  }
  if (body.action === 'forget') {
    for (const id of looks) dropLook(id);
    return json({ ok: true });
  }
  if (
    body.action === 'compose' ||
    body.action === 'draft' ||
    body.action === 'explain' ||
    body.action === 'ask' ||
    body.action === 'screen' ||
    body.action === 'annotate' ||
    body.action === 'agent' ||
    body.action === 'form'
  ) {
    const instruction = typeof body.instruction === 'string' ? body.instruction : undefined;
    let reason: Action['reason'] = 'failed';
    try {
      const answer = await pillAsk(
        body.action,
        context,
        instruction,
        looks,
        typeof body.chat === 'string' ? body.chat : undefined,
        body.spoken === true,
        request.signal,
        typeof body.exchange === 'string' ? body.exchange : undefined,
        body.scrolled === true
      );
      reason =
        'deferred' in answer && answer.deferred
          ? 'deferred'
          : 'reason' in answer && answer.reason === 'denied'
            ? 'denied'
            : 'error' in answer
              ? 'failed'
              : 'ok';
      return json(answer);
    } finally {
      report(body.action, reason, Math.min(looks.length, MOST_LOOKS));
    }
  }
  error(400, 'action: not one the pill knows');
}
