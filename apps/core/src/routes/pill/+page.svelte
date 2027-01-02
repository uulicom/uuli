<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { messageSpelling } from '#lib/settings/spelling.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { holdComposer } from '#lib/voice/composer-dictation.ts';
  import { HUD_CHANNEL, hudCounts, type HudChat } from '#lib/chats/hud.ts';
  import { followPermits, permits } from '#lib/permits/permits.svelte.ts';
  import Notifications from './Notifications.svelte';
  import { hudEvent } from './notify.ts';
  import { cancelShortcutMatches } from '#lib/settings/voice-shortcut.ts';
  import { onMount, tick } from 'svelte';
  import { still } from '#lib/ui/motion.ts';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { voiceHeaders, voiceState, voiceID, signalBand } from '#lib/voice/diagnostics.ts';
  import { MicrophoneError } from '#lib/voice/inputs.ts';
  import Microphone from '#lib/voice/Microphone.svelte';
  import { hasSpeech } from '#lib/voice/speech.ts';
  import { launchRequest, windowRequest, windowLabels } from '#lib/screen/launch.ts';
  import { Listener, SpeechModelError, transcribe } from '#lib/voice/listen.ts';
  import { Asks, pasteThroughPill, putNote, whyNotPut } from './put.ts';
  import {
    idleCentre,
    inShell,
    isDrag,
    listen,
    onPillReady,
    shell,
    staysOpen,
    type Edge,
    type Front,
    type Region,
    type Seen
  } from './shell.ts';

  /**
   * The pill (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md): Uuli over
   * every app. Closed, it shows the mark and any pending decision count. Pointing at it opens the microphone where the mark
   * was and a line to type; an ask takes a picture of the front window or each full window the
   * user marked. While Uuli works a larger mark sits over its status bar,
   * with the keys back in the app. An answer unfolds under it; a draft goes into the app's text box only
   * on the click on "Put it in", and the pill then closes with a line that says so. A press
   * anywhere else folds it, with the answer still there to point at for a couple of minutes.
   */
  import type { Strokes } from '#lib/screen/geometry.ts';
  import {
    SpokenThread,
    warpDictation,
    micMessage,
    micReason,
    micProgress,
    recordingPayload,
    micState,
    monoSamples,
    HOLD_SECONDS,
    timeLeft,
    type Hold,
    type Editor
  } from './voice.ts';
  import { renderMarkdown } from '#lib/ui/markdown.ts';
  import { moveMark, type AnnotationStep, type Annotation } from '#lib/screen/annotations.ts';
  import { SpokenReplies } from './spoken.svelte.ts';
  import {
    destinations,
    labels,
    isDestination,
    canPlace,
    chatApps,
    type MessageThread,
    type Destination
  } from '#lib/screen/destination.ts';
  let destination = $state<Destination | null>(null);
  let attachment = $state('');
  let conversations = $state.raw<MessageThread[]>([]);
  let recipients: string[] = [];
  let choosingChat = $state(false);
  type Mode = 'compose' | 'draft' | 'agent' | 'form' | 'annotate';
  let markedAnswer = $state(false);
  let ink = $state(false);
  let shapes = $state.raw<Annotation[]>([]);
  type Monitor = { stamp: number; x: number; y: number; width: number; height: number };
  type Target = {
    monitor?: Monitor;
    pid: number;
    token: number;
    movable?: boolean;
    bounds?: Annotation['bounds'];
  };
  function placed(marks: Annotation[], target: Target) {
    const b = target.bounds;
    return b ? marks.map((mark) => moveMark(mark, b[0], b[1])) : marks;
  }
  const drawingErrors = {
    'drawing-window': 'Return to the original window to show these marks.',
    'drawing-scroll': 'The view scrolled. Ask again to refresh the marks.',
    'drawing-frame': 'The window moved or changed size. Ask again to line up the marks.',
    'drawing-page': 'Return to the original tab or page to show these marks.',
    'drawing-unavailable': 'I couldn’t verify the original view. Ask again to refresh the marks.'
  };
  type DrawingError = keyof typeof drawingErrors;
  let pictured = $state.raw<Target | null>(null);
  let regionTarget: Target | null = null;
  let drawingTrace: string | undefined;
  let drawing = 0;
  let steps = $state.raw<AnnotationStep[]>([]);
  let presenting = $state(false);
  let stepIndex = $state(0);
  let captioned = $state(false);
  let sequence = 0;

  function stopReply() {
    sequence++;
    presenting = false;
    spoken.stop();
  }

  async function present(withVoice: boolean) {
    stopReply();
    const run = sequence;
    presenting = true;
    captioned = !withVoice || !spoken.enabled;
    let previous = retained;
    try {
      for (const [i, step] of steps.entries()) {
        if (run !== sequence) return;
        if (pictured) {
          const mismatch = await drawingMismatch(pictured);
          if (run !== sequence) return;
          if (mismatch) {
            hideInk();
            return drawingStopped(mismatch);
          }
        }
        stepIndex = i;
        const count = step.through - previous;
        if (count || (i === 0 && retained)) {
          if (!pictured) return;
          drawing++;
          await shell('pill_annotate', {
            pid: pictured.pid,
            marks: placed(shapes.slice(0, step.through), pictured),
            previous: i === 0 ? 0 : previous,
            retained
          });
          if (run !== sequence) return;
        }
        previous = step.through;
        // Keep the last strokes visible long enough even in silent steps.
        const pause = count ? 850 + Math.min(1800, (count - 1) * 310) : 0;
        const line = !captioned && step.speech;
        const readTime =
          captioned && step.speech && steps.length > 1
            ? Math.min(10000, 900 + step.speech.length * 55)
            : 0;
        await Promise.all([
          line ? spoken.narrate(line, i === 0 ? exchange : undefined) : undefined,
          new Promise((resolve) => setTimeout(resolve, Math.max(pause, readTime)))
        ]);
        if (spoken.error) {
          if (run === sequence && shapes.length) void showInk();
          return;
        }
      }
    } finally {
      if (run === sequence) presenting = false;
    }
  }

  function replay() {
    if (steps.length) void present(spoken.enabled);
    else void spoken.play(script);
  }

  async function monitorFor(f: Front | null) {
    return shell<Monitor>('pill_drawing_target', { pid: f?.pid ?? 0, monitor: true });
  }
  let monitorPin = $state<Promise<Monitor | null> | null>(null);
  let screenLabel = $state(false);
  $effect(() => {
    const f = front;
    screenLabel = false;
    if (!open) {
      monitorPin = null;
      return;
    }
    const pin = monitorFor(f);
    monitorPin = pin;
    let live = true;
    void pin.then((m) => {
      if (live) screenLabel = !!m;
    });
    return () => {
      live = false;
    };
  });

  async function captureTarget(pid?: number): Promise<Target | null> {
    if (!pid) return null;
    const token = await shell<number | DrawingError>('pill_drawing_target', { pid });
    return typeof token === 'number' && token > 0 ? { pid, token } : null;
  }

  async function drawingMismatch(
    target: Target | null,
    refresh = false
  ): Promise<DrawingError | null> {
    if (!target) return 'drawing-unavailable';
    if (target.monitor) {
      if ((front?.pid ?? 0) !== target.pid) return 'drawing-window';
      const current = await monitorFor(front);
      return current && current.stamp === target.monitor.stamp ? null : 'drawing-frame';
    }
    if (front?.pid !== target.pid) return 'drawing-window';
    const result = await shell<
      number | DrawingError | { token: number; bounds: Annotation['bounds'] }
    >('pill_drawing_target', {
      pid: target.pid,
      expected: target.token,
      movable: !!target.movable,
      refresh
    });
    if (front?.pid !== target.pid) return 'drawing-window';
    if (result && typeof result === 'object' && result.token === target.token) {
      const [, , width, height] = result.bounds;
      if (
        target === pictured &&
        shapes.some((mark) => mark.bounds[2] !== width || mark.bounds[3] !== height)
      )
        return 'drawing-frame';
      target.bounds = result.bounds;
      return null;
    }
    if (result === target.token) return null;
    return typeof result === 'string' && Object.hasOwn(drawingErrors, result)
      ? result
      : 'drawing-unavailable';
  }

  function hideInk() {
    if (presenting) stopReply();
    drawing++;
    if (shapes.length || ink) void shell('pill_annotate', { marks: [] });
    ink = false;
  }

  function drawingStopped(reason: DrawingError) {
    voiceState(drawingTrace, 'pill', reason);
    noteGood = false;
    note = drawingErrors[reason];
  }

  async function showInk() {
    const requested = ++drawing;
    const pending = shapes;
    const target = pictured;
    if (!pending.length) return;
    const mismatch = await drawingMismatch(target);
    if (pending !== shapes || requested !== drawing) return;
    if (mismatch || !target) return drawingStopped(mismatch ?? 'drawing-unavailable');
    if (Object.values(drawingErrors).includes(note)) note = '';
    await shell('pill_annotate', { pid: target.pid, marks: placed(pending, target), retained });
  }

  // A keyboard tab change or navigation can leave the same app in front.
  // Check only while marks are visible, with at most one check in flight.
  $effect(() => {
    if (!ink) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function verify() {
      const before = pictured?.bounds;
      const mismatch = await drawingMismatch(pictured);
      if (stopped || !ink) return;
      if (
        !mismatch &&
        before &&
        pictured?.bounds &&
        (before[0] !== pictured.bounds[0] || before[1] !== pictured.bounds[1])
      ) {
        hideInk();
        return;
      }
      if (mismatch) {
        hideInk();
        drawingStopped(mismatch);
        return;
      }
      timer = setTimeout(verify, 750);
    }
    timer = setTimeout(verify, 750);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  const spoken = new SpokenReplies();
  let speechSaveError = $state(false);
  let speechChange = 0;
  function chooseSpeech(enabled: boolean) {
    thread.clear();
    stopReply();
    spoken.setEnabled(enabled);
    speechSaveError = false;
    if (!inShell()) return;
    const change = ++speechChange;
    void shell<boolean>('pill_spoken', { enabled }).then((saved) => {
      if (change === speechChange) speechSaveError = !saved;
    });
  }
  const thread = new SpokenThread();
  let voiced = $state(false);
  let script = $state('');
  let voiceAsk = $state(false);
  // A silent release leaves a dismissible message even after the recording ends.
  let dictationId: number | null = null;
  // Escape belongs to the foreground app whenever the pill is idle.
  let cancelKey = 'Escape';
  let cancelTicket = 0;
  type AppPrompt = {
    heard: string;
    saved: number | null;
    previous: string | null;
    candidates: number[];
    apps: { name: string; bundle: string }[];
  };
  let suggestion = $state.raw<(AppPrompt & { id: number; trace?: string }) | null>(null);
  let choosingApp = $state(false);
  let appFilter = $state('');
  $effect(() => {
    if (!suggestion) return;
    const timeout = setTimeout(() => {
      suggestion = null;
      appFilter = '';
      void shell('pill_release');
      fail('That app choice expired. Ask again to pick an app.');
    }, 60000);
    return () => clearTimeout(timeout);
  });
  let nextTicket = 0;
  let activeAsk: { ticket: number; cancel: AbortController; trace?: string } | null = null;
  let held = $state.raw<Hold | null>(null);
  let choosingMic = $state(false);
  let micChoice = $state('');
  let micError = '';
  let micPermission = $state(false);
  let remaining = $state(HOLD_SECONDS);
  let countdown: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let marks = $state<Strokes>([]);
  let chat = $state('');
  let exchange = $state('');
  let savingChat = $state(false);
  let compactReply = $state(false);
  let mode = $state<Mode | null>(null);
  let followable = $state(false);
  let marksExpired = false;
  let retained = 0;
  const following = $derived(
    !!(exchange && followable && pictured && mode === 'annotate' && !chat)
  );
  // A live answer keeps its lease. No picture or text leaves the page on this timer.
  $effect(() => {
    const id = exchange;
    const target = pictured;
    if (!open || !id) return;
    const timer = setInterval(() => {
      void post({ action: 'keep-screen', exchange: id });
      if (target && !ink) void drawingMismatch(target);
    }, 60000);
    return () => clearInterval(timer);
  });

  function setExchange(id = '', available = false) {
    if (exchange && exchange !== id) void post({ action: 'forget-screen', exchange });
    exchange = id;
    followable = available;
    marksExpired = false;
  }
  let changedApp = false;
  type FormOptions = { value: string; source: string }[][];
  let form = $state<{
    id: string;
    labels: string[];
    values: string[];
    options?: FormOptions;
  } | null>(null);
  let transcript = $state('');
  let targetPid: number | undefined;

  interface Look {
    id: string;
    kind: 'window' | 'region';
    size: { width: number; height: number };
    lines: number;
  }

  const devProfile = import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV;
  const appName = devProfile ? 'Uuli Dev' : 'Uuli';
  const accessHelp = `macOS denied Accessibility to this copy of ${appName}. If it’s already on, remove the old entry. Click Show in Finder, drag the current app into Accessibility, then click Check access.`;
  const DID_NOT_WORK = 'That did not work. Try again.';
  const MOST_REGIONS = 6;
  /** How long the row says what was just done, and how long a folded answer is kept. */
  const FLASH_MS = 2600;
  const KEPT_MS = 120_000;

  let front = $state<Front | null>(null);
  let edge = $state<Edge>('top');
  let slot = 2;
  let over = $state(false);
  let open = $state(false);
  let notifications = $state(false);
  let openFailed = $state(false);
  let rows = $state.raw<HudChat[]>([]);
  const counts = $derived(hudCounts(rows, permits.asks));
  onMount(followPermits);
  onMount(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(HUD_CHANNEL);
    channel.onmessage = ({ data }) => {
      if (Array.isArray(data?.rows)) {
        // Keep a live review mounted across identical activity snapshots.
        rows = data.rows.map((row: HudChat) => {
          const previous = rows.find((old) => old.id === row.id);
          return previous && JSON.stringify(previous) === JSON.stringify(row) ? previous : row;
        });
      }
    };
    channel.postMessage('snapshot');
    const update = (e: Event) => {
      if (e.type === 'uuli-permit-answered') hudEvent('answered');
      const refresh = (e as CustomEvent).detail;
      if (refresh) channel.postMessage({ refresh });
    };
    window.addEventListener('uuli-review-updated', update);
    window.addEventListener('uuli-permit-answered', update);
    return () => {
      channel.close();
      window.removeEventListener('uuli-review-updated', update);
      window.removeEventListener('uuli-permit-answered', update);
    };
  });
  let typing = $state(false);
  let text = $state('');
  let preview = $state('');
  const line = $derived(preview ? [text.trimEnd(), preview].filter(Boolean).join(' ') : text);
  let busy = $state<null | 'looking' | 'thinking' | 'pasting'>(null);
  let result = $state('');
  let note = $state('');
  let noteGood = $state(true);
  let retryLook = $state<{ action: Mode | 'region'; permission: boolean } | null>(null);
  let pastePermission = $state<'accessibility' | 'automation' | null>(null);
  let checkingAccess = $state(false);
  /** The window picture goes with an ask unless the user turns it off or marked windows. */
  let withWindow = $state(true);
  let regions = $state<Look[]>([]);
  /** What the last answer looked at, to say so under it. */
  let sawLine = $state('');
  /** The first time a picture would help: the ask waits on the user's yes or no. */
  let asking = $state<Mode | null>(null);
  let onceAnswer: ((yes: boolean) => void) | null = $state(null);
  let reconnecting = $state(false);
  let shortcutNotice = $state('');
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let starting = $state(false);
  let listening = $state(false);
  let hasSignal = $state(false);
  const openingMic = $derived(starting || (listening && !hasSignal));
  let noSignal = $state(false);
  const micStatus = $derived(noSignal ? 'No microphone signal yet' : 'Opening microphone…');
  let level = $state(0);
  /** The app the answer is about: "Put it in" goes there, and only while it is still in front. */
  let seen = $state<Seen>({});
  /** What they last asked, for "Draft again". */
  let asked = $state('');
  /** What was just done, said in the row for a moment: "In Notes", "Copied". */
  let flash = $state('');
  let verifiedFlash = $state(true);
  /** The answer is dealt with (put in, copied, or left by a press elsewhere): it no longer holds the pill open. */
  let settled = $state(false);
  /** They went back to their work while Uuli was working: the answer waits behind the row. */
  let left = false;
  let waiting = $state(false);
  /** A region is being marked on the stage, where every press is somewhere else. */
  let picking = $state(false);
  let transcribing = $state(false);
  let dragging = $state(false);
  const recording = $derived(starting || listening || transcribing);

  let root: HTMLElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let closing: ReturnType<typeof setTimeout> | undefined;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let flashing: ReturnType<typeof setTimeout> | undefined;
  let listener: Listener | null = null;
  /** Which ask is the current one: an answer to a cleared ask is dropped. */
  const asks = new Asks();

  const app = $derived(front && !front.own ? front.app : '');
  const canClear = $derived(
    !!(
      result ||
      attachment ||
      transcript ||
      form ||
      note ||
      text ||
      regions.length ||
      marks.length ||
      asking ||
      onceAnswer
    )
  );
  const pinned = $derived(
    staysOpen({
      typing: typing || choosingMic || picking,
      text,
      busy: busy !== null,
      listening: recording || !!held,
      result: !!(result || attachment || transcript || form),
      note: note !== '',
      looks: regions.length,
      asking: asking !== null || onceAnswer !== null,
      settled
    })
  );
  /** The line, the buttons and the answer show; while Uuli works the pill is its row alone. */
  const unfolded = $derived(!dragging && !held && open && busy === null);

  let windowTitle = $state('');
  // Refresh while expanded, including tab changes within a single app.
  // This local label never enters the request.
  $effect(() => {
    const pid = front?.pid;
    windowTitle = '';
    if (!unfolded || notifications || choosingMic || picking || !app || !pid || !inShell()) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const title = await shell<string>('pill_title', { pid });
      if (stopped) return;
      windowTitle = title?.trim() ?? '';
      timer = setTimeout(refresh, 1200);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  function setOpen(next: boolean) {
    clearTimeout(closing);
    clearTimeout(opening);
    if (!next) {
      openFailed = false;
      notifications = false;
      choosingMic = false;
      micChoice = '';
    }
    open = next;
  }

  /** The pointer came or went: open after a beat, so passing over the pill opens nothing. */
  function hover(isOver: boolean) {
    over = isOver;
    clearTimeout(closing);
    clearTimeout(opening);
    if (isOver)
      opening = setTimeout(() => {
        if (!open && !busy && !held && !recording && !dragging)
          notifications = counts.decisions > 0;
        open = true;
      }, 140);
    else if (!pinned || notifications) closing = setTimeout(() => setOpen(false), 320);
  }

  // Nothing of the user's is left in it and the pointer is away: it closes.
  $effect(() => {
    if (!pinned && !over && open && inShell()) {
      clearTimeout(closing);
      closing = setTimeout(() => setOpen(false), 320);
    }
  });

  const canCancel = $derived(
    !!(
      held ||
      recording ||
      busy ||
      dragging ||
      picking ||
      waiting ||
      ink ||
      presenting ||
      spoken.busy ||
      flash ||
      (open && (canClear || typing || choosingMic || choosingChat))
    )
  );
  // Keep one shortcut across the transition from thinking to an answer or error.
  // Matching tickets prevent a delayed cleanup or key event affecting the next action.
  $effect(() => {
    if (!canCancel || !inShell()) return;
    const ticket = ++cancelTicket;
    const args = { ticket, active: true, hold: held?.id, dictation: held?.kind === 'dictation' };
    const arm = () => void shell('pill_cancel_key', args);
    arm();
    const timer = setInterval(arm, 60000);
    return () => {
      clearInterval(timer);
      void shell('pill_cancel_key', { ticket, active: false });
    };
  });

  // A voice shortcut can show the pill just for this conversation.
  $effect(() => {
    if (!open && !busy && !dragging && !held && !canCancel) {
      dictationId = null;
      void shell('pill_release', { dismiss: true });
    }
  });

  // A folded answer is kept for a while, then let go.
  $effect(() => {
    if (open || busy || presenting || spoken.busy || transcript || !canClear) return;
    const t = setTimeout(reset, KEPT_MS);
    return () => clearTimeout(t);
  });

  // Pointing at a waiting answer is seeing it.
  $effect(() => {
    if (unfolded && !notifications) waiting = false;
  });

  /** Folds to the row. What is in the pill stays, to point at again. */
  function fold() {
    hideInk();
    typing = false;
    input?.blur();
    // In a browser the page stays open, to be looked at.
    if (inShell()) setOpen(false);
  }

  /** The work is done: the row says so for a moment, and the pill closes. */
  function done(said: string, verified = true) {
    settled = true;
    verifiedFlash = verified;
    flash = said;
    clearTimeout(flashing);
    flashing = setTimeout(() => (flash = ''), FLASH_MS);
    fold();
  }

  /** A press somewhere else, or another app came forward: they are back at their work. */
  function away(changingApp = false) {
    if (!changingApp && choosingChat && destination && canPlace(destination, front)) return;
    if (picking || held || recording || busy === 'pasting' || !inShell()) return;
    if (changingApp) {
      changedApp = true;
      followable = false;
    }
    thread.clear();
    stopReply();
    if (busy) left = true;
    else if (!open) return;
    settled = true;
    fold();
  }

  /** Work ended with something to read: it unfolds, or waits behind the row if they left. */
  function show() {
    if (left) waiting = true;
    else setOpen(true);
    left = false;
  }

  /** Opens the line and puts the keys in it. */
  async function focusLine() {
    notifications = false;
    compactReply = false;
    setOpen(true);
    await shell('pill_keys');
    await tick();
    input?.focus();
  }

  function releaseEditor(editor?: Editor | null) {
    editor?.composer?.cancel();
    if (editor?.id) void post({ action: 'cancel', editor: editor.id });
  }

  function clearOutput() {
    compactReply = false;
    suggestion = null;
    attachment = '';
    conversations = [];
    recipients = [];
    destination = null;
    choosingChat = false;
    markedAnswer = false;
    hideInk();
    shapes = [];
    pictured = null;
    drawingTrace = undefined;
    stopReply();
    spoken.forget();
    steps = [];
    script = '';
    releaseEditor(form);
    transcript = '';
    form = null;
    chat = '';
    setExchange();
    retained = 0;
    savingChat = false;
    result = '';
  }

  function reset(keepThread = false) {
    dictationId = null;
    if (!keepThread) thread.clear();
    voiced = false;
    clearOutput();
    onceAnswer?.(false);
    clearTimeout(flashing);
    flash = '';
    micChoice = '';
    seen = {};
    marks = [];
    targetPid = undefined;
    asks.clear();
    pastePermission = null;
    retryLook = null;
    if (regions.length) void forget(regions.map((r) => r.id));
    text = '';
    note = '';
    mode = null;
    regions = [];
    sawLine = '';
    asking = null;
    busy = null;
    asked = '';
    settled = false;
    waiting = false;
    left = false;
  }

  /** Start again without carrying a previous screen answer forward. */
  function startFresh() {
    reset();
    void focusLine();
  }

  function cancelPill() {
    if (notifications) {
      notifications = false;
      return;
    }
    if (dictationId !== null) return dismissDictation(dictationId);
    close();
  }

  /** Cancel pending work before clearing the view so late results cannot reopen it. */
  function close() {
    if (activeAsk && (busy === 'thinking' || busy === 'looking')) {
      activeAsk.cancel.abort();
      voiceState(activeAsk.trace, 'pill', 'cancelled');
      releaseAsk(activeAsk.ticket);
    }
    if (picking || dragging) void shell('pill_pick', { draw: false, cancel: true });
    picking = dragging = false;
    press = null;
    cancelVoice();
    reset();
    typing = false;
    input?.blur();
    setOpen(false);
  }

  async function post<T>(
    body: Record<string, unknown>,
    trace?: string,
    signal?: AbortSignal
  ): Promise<T | null> {
    try {
      const r = await fetch('/api/pill', {
        signal,
        method: 'POST',
        headers: { ...voiceHeaders(trace), 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      return (await r.json()) as T;
    } catch {
      return null;
    }
  }

  const forget = (looks: string[]) => post({ action: 'forget', looks });

  function fail(message: string | undefined) {
    busy = null;
    noteGood = false;
    note = message || DID_NOT_WORK;
    show();
  }

  type LookAnswer = {
    look?: Look;
    additional?: Look[];
    need?: 'switch';
    error?: string;
    reason?: string;
  };

  function pictures(got: LookAnswer | null) {
    return got?.look ? [got.look, ...(got.additional ?? [])] : [];
  }
  function lookFailed(got: LookAnswer | null, action: Mode | 'region') {
    if (got?.reason === 'denied' || got?.reason === 'unavailable' || got?.reason === 'failed') {
      retryLook = { action, permission: got.reason === 'denied' };
    }
    fail(got?.error);
  }

  async function checkAccess() {
    if (checkingAccess || pastePermission !== 'accessibility') return;
    checkingAccess = true;
    const status = await post<{ allowed: boolean | null }>({ action: 'typing-access' });
    checkingAccess = false;
    if (pastePermission !== 'accessibility') return;
    if (transcript || mode === 'form') {
      noteGood = status?.allowed === true;
      note =
        status?.allowed === true
          ? transcript
            ? 'Accessibility is on. Copy this transcript or dictate again in the original field.'
            : 'Accessibility is on. Try again in the original window.'
          : status?.allowed === false
            ? accessHelp
            : 'Uuli could not check Accessibility. Try again.';
      if (noteGood) pastePermission = null;
      return;
    }
    if (status?.allowed === true) {
      pastePermission = null;
      noteGood = true;
      note = `Accessibility is on. Return to ${seen.app ?? 'the app'} and click Put it in again.`;
    } else if (status?.allowed === false) {
      note = `macOS still denies access to this copy of ${appName}. If its switch is already on, remove that entry, then drag the app from Finder into Accessibility. Your draft is on the clipboard.`;
    } else
      note =
        'Uuli could not check access. Click the typing field and press Command V to paste your draft.';
  }

  async function openSettings(open: 'accessibility' | 'automation' | 'screen' | 'show-app') {
    const previous = note;
    const opened = await fetch('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ open })
    })
      .then((r) => r.json())
      .catch(() => null);
    if (previous === note && !opened?.ok) {
      if (open === 'show-app') {
        note = `In Accessibility, click + and select ${appName} in ${devProfile ? '~/Applications' : 'Applications'}.`;
        return;
      }
      const pane =
        open === 'screen'
          ? 'Screen & System Audio Recording'
          : open === 'automation'
            ? 'Automation'
            : 'Accessibility';
      note = `Open System Settings manually. Under Privacy & Security, choose ${pane} and turn on ${devProfile ? 'Uuli Dev' : 'Uuli'}.`;
    }
  }

  function releaseAsk(ticket: number) {
    if (activeAsk?.ticket !== ticket) return;
    activeAsk = null;
    voiceAsk = false;
  }

  /** Leave typing focus in the original app. */
  async function go(m: Mode, decided = false, trace = voiceID()) {
    if (busy || recording || held || asking || onceAnswer || picking || savingChat) return;
    const instruction = text.trim() || (result && m === mode ? asked : '');
    if (!instruction) return;
    const ticket = ++nextTicket;
    const cancel = new AbortController();
    activeAsk = { ticket, cancel, trace };
    voiceAsk = voiced;
    typing = false;
    void shell('pill_release');
    return ask(m, decided, trace, instruction, cancel.signal).finally(() => {
      releaseAsk(ticket);
    });
  }

  async function ask(
    m: Mode,
    decided: boolean,
    trace: string | undefined,
    instruction: string,
    signal: AbortSignal
  ) {
    let title = voiced ? '' : windowTitle;
    const requestedByVoice = voiced;
    const speak = requestedByVoice && spoken.enabled;
    const markedRequest = !!(marks.length || regions.length);
    if (m === 'draft' && !withWindow && !regions.length && !marks.length) m = 'agent';
    const candidate =
      following &&
      (m === 'agent' || m === 'annotate') &&
      (withWindow || markedRequest) &&
      !changedApp
        ? pictured
        : null;
    if (!candidate) clearOutput();
    else stopReply();
    mode = candidate ? 'annotate' : m;
    pastePermission = null;
    retryLook = null;
    note = '';
    sawLine = '';
    flash = '';
    settled = false;
    waiting = false;
    left = false;
    changedApp = false;
    busy = 'looking';
    const current = asks.start();
    // The window or marked region supplies context. Never fetch the focused field.
    const noted: Seen =
      front && !front.own ? { pid: front.pid, bundle: front.bundle, app: front.app } : {};
    if (targetPid && noted.pid !== targetPid) {
      marks = [];
      targetPid = undefined;
      return fail('The app changed. Check your words and try again.');
    }
    if ((marks.length || m === 'form') && !noted.pid)
      return fail('Point inside the app you want Uuli to see.');
    seen = noted;
    if (!title && noted.pid && (speak || withWindow || markedRequest)) {
      title = (await shell<string>('pill_title', { pid: noted.pid }))?.trim() ?? '';
      if (!current()) return;
      if (front?.pid !== noted.pid)
        return fail('The app changed. Ask again in the original window.');
    }
    // Verify the same native window and page on both sides of capture.
    const mismatch = candidate ? await drawingMismatch(candidate) : null;
    if (!current()) return;
    const scrolled = mismatch === 'drawing-scroll';
    const previous = candidate && (!mismatch || scrolled) && !changedApp ? exchange : '';
    if (candidate && !previous) {
      clearOutput();
      mode = m;
    }
    if (scrolled && previous) {
      marksExpired = true;
      hideInk();
      const moved = await drawingMismatch(candidate, true);
      if (!current()) return;
      if (moved) return fail('The view changed. Check the window and ask again.');
      shapes = [];
      steps = [];
      retained = 0;
    }
    const monitor =
      withWindow && !markedRequest && !previous && (m === 'agent' || m === 'annotate')
        ? await (monitorPin ?? monitorFor(front))
        : null;
    if (!current()) return;
    const target: Target | null = monitor
      ? { pid: front?.pid ?? 0, token: monitor.stamp, monitor }
      : previous
        ? candidate
        : regions.length
          ? regionTarget
          : withWindow || marks.length
            ? await captureTarget(noted.pid)
            : null;
    if (!current()) return;
    let looks = regions.map((r) => r.id);
    let saw = regions.length
      ? regions.length === 1
        ? 'the window you marked'
        : `the ${regions.length} windows you marked`
      : '';
    if (!looks.length && (withWindow || marks.length) && (seen.pid || monitor)) {
      let got: LookAnswer | null;
      if (monitor) {
        const changed = await drawingMismatch(target);
        if (!current()) return;
        if (changed) return fail('The screen changed. Open Ask again.');
        await shell('pill_cloak', { on: true });
        try {
          if (!current()) return;
          await new Promise((r) => setTimeout(r, 60));
          if (!current()) return;
          got = await post<LookAnswer>({ action: 'look', context: seen, rect: monitor }, trace);
          if (!current()) return void (got?.look && forget(pictures(got).map((r) => r.id)));
        } finally {
          await shell('pill_cloak', { on: false });
        }
        if (!current()) return void (got?.look && forget(pictures(got).map((r) => r.id)));
        if (got?.look) {
          const moved = await drawingMismatch(target);
          if (!current()) return void forget(pictures(got).map((r) => r.id));
          if (moved) {
            void forget(pictures(got).map((r) => r.id));
            return fail('The screen changed. Nothing was sent.');
          }
        }
      } else got = await post<LookAnswer>({ action: 'look', context: seen, marks }, trace);
      // Cleared meanwhile: the look is taken back and nothing is asked.
      if (!current()) return void (got?.look && forget(pictures(got).map((r) => r.id)));
      if (got?.need === 'switch') {
        // "Not now" asks without a picture, this once.
        if (!decided) {
          busy = null;
          asking = m;
          show();
          return;
        }
      } else if (got?.look) {
        looks = pictures(got).map((r) => r.id);
        saw = marks.length
          ? looks.length === 1
            ? 'the window you marked'
            : `the ${looks.length} windows you marked`
          : monitor
            ? 'the current screen'
            : `the ${seen.app ?? 'app'} window`;
      } else return lookFailed(got, m);
    }
    busy = 'thinking';
    // Each look is used once: the core removes it with the answer.
    regions = [];
    marks = [];
    targetPid = undefined;
    if (previous && looks.length) {
      const moved = await drawingMismatch(target);
      if (!current()) return void forget(looks);
      if (moved || changedApp) {
        void forget(looks);
        hideInk();
        return fail('The view changed. Check the window and ask again.');
      }
      mode = m = 'annotate';
    } else if (previous) {
      clearOutput();
      mode = m;
    }
    type PillAnswer = {
      speech?: string;
      exchange?: string;
      followable?: boolean;
      retained?: number;
      text?: string;
      error?: string;
      note?: string;
      editor?: string;
      labels?: string[];
      values?: string[];
      options?: FormOptions;
      annotations?: Annotation[];
      steps?: AnnotationStep[];
      attachment?: string;
      reason?: string;
      deferred?: boolean;
    };
    let direct: PillAnswer | undefined;
    if (m === 'agent' && looks.length) {
      const screen = await post<PillAnswer>(
        { action: 'screen', instruction, looks, context: seen, spoken: speak },
        trace,
        signal
      );
      if (!current()) {
        if (screen?.exchange) void post({ action: 'forget-screen', exchange: screen.exchange });
        return void forget(looks);
      }
      if (!screen || screen.error) {
        void forget(looks);
        return fail(screen?.error);
      }
      if (!screen.deferred) {
        direct = screen;
        mode = m = 'annotate';
      }
    }
    // Only the original words can choose a task, recipient or editable preview.
    if (m === 'agent') {
      const preview = await post<{ mode: Mode | Destination; names?: string[] }>(
        {
          action: 'presentation',
          instruction,
          looks
        },
        trace,
        signal
      );
      if (!current()) return void forget(looks);
      // If classification fails, an attached screen still gets a tool-free answer.
      if (!preview?.mode && looks.length) mode = m = 'annotate';
      if (isDestination(preview?.mode) || preview?.mode === 'compose') {
        destination = isDestination(preview.mode) ? preview.mode : null;
        if (destination === 'messages') recipients = preview.names ?? [];
        mode = m = 'compose';
      } else if (
        preview?.mode === 'form' ||
        preview?.mode === 'draft' ||
        preview?.mode === 'annotate'
      ) {
        m = preview.mode;
        mode = m;
      }
      if (m === 'form') {
        const now = title ? await shell<string>('pill_title', { pid: seen.pid }) : '';
        if (!current()) return void forget(looks);
        if (!seen.pid || seen.pid !== front?.pid || (title && now !== title)) {
          void forget(looks);
          return fail('The window changed. Return to the form and ask again.');
        }
      }
    }
    if (m === 'agent' && speak && !markedRequest && !left) chat = thread.take(seen.pid, title);
    else thread.clear();
    if (m === 'agent' && !chat) {
      const created = await fetch('/api/chats', {
        signal,
        method: 'POST',
        headers: { ...voiceHeaders(trace), 'content-type': 'application/json' },
        body: '{}'
      })
        .then((r) => r.json())
        .catch(() => null);
      if (!current()) return void forget(looks);
      if (!created?.chat?.id) {
        void forget(looks);
        fail('Uuli could not start a chat. Try again.');
        return;
      }
      chat = created.chat.id;
    }
    const answer =
      direct ??
      (await post<PillAnswer>(
        {
          chat: chat || undefined,
          exchange: m === 'annotate' ? previous || undefined : undefined,
          scrolled: marksExpired,
          spoken: speak,
          action: m,
          context: seen,
          instruction: instruction || undefined,
          looks
        },
        trace,
        signal
      ));
    // Cleared meanwhile: the answer is dropped, never shown and never put anywhere.
    if (!current()) {
      if (answer?.exchange) void post({ action: 'forget-screen', exchange: answer.exchange });
      return releaseEditor({ id: answer?.editor });
    }
    if (!answer || answer.error) {
      if (answer?.reason === 'denied') {
        pastePermission = 'accessibility';
        return fail(accessHelp);
      }
      return fail(answer?.error);
    }
    const conversation = m === 'agent' || m === 'annotate';
    // A click back in the same window while waiting is normal during a voice ask.
    // Do not replay over a different app, a new tab, or a window we cannot verify.
    if (m === 'annotate' || answer.annotations?.length) {
      if (target) {
        target.movable = !!answer.followable;
        target.bounds = undefined;
      }
      pictured = target;
      drawingTrace = trace;
      if (m === 'annotate' && !answer.annotations?.length)
        voiceState(trace, 'pill', 'drawing-empty');
    }
    if (m === 'annotate' && (requestedByVoice || previous)) {
      const mismatch = await drawingMismatch(target);
      if (!current()) return;
      left = changedApp || !!mismatch;
      if (!left) settled = false;
      if (mismatch && answer.annotations?.length) drawingStopped(mismatch);
    } else if (conversation && requestedByVoice && seen.pid) {
      const now = title ? await shell<string>('pill_title', { pid: seen.pid }) : '';
      if (!current()) return;
      left = changedApp || front?.pid !== seen.pid || (title ? now?.trim() !== title : left);
      if (!left) settled = false;
    }
    setExchange(answer.exchange, answer.followable);
    retained = answer.retained ?? 0;
    if (previous) {
      spoken.forget();
      if (left || !answer.annotations?.length) hideInk();
      shapes = [];
    }
    compactReply = m === 'annotate' && requestedByVoice && !!answer.text;
    markedAnswer = markedRequest;
    steps = answer.steps ?? [];
    if (answer.annotations?.length) {
      shapes = answer.annotations;
      if (!left && !steps.length) void showInk();
    }
    if (answer.editor && answer.labels && answer.values)
      form = {
        id: answer.editor,
        labels: answer.labels,
        values: answer.values,
        options: answer.options
      };
    busy = null;
    result = answer.text ?? '';
    attachment = m === 'compose' ? (answer.attachment ?? '') : '';
    voiced = false;
    asked = instruction;
    text = '';
    sawLine = saw ? `Uuli looked at ${saw}.` : '';
    if (answer.note) {
      note = answer.note;
      noteGood = false;
    }
    const here = !left && (!seen.pid || front?.pid === seen.pid);
    if (m === 'compose' && destination === 'messages' && recipients.length) {
      const original = seen.pid;
      const active = here && !note && (!original || front?.pid === original);
      busy = 'thinking';
      // Give the user a chance to see the outline while matching the conversation.
      const [found] = await Promise.all([
        findMessages(requestedByVoice),
        attachment && active
          ? new Promise((resolve) => setTimeout(resolve, 750))
          : Promise.resolve()
      ]);
      if (!current()) return;
      busy = null;
      conversations = found?.matches ?? [];
      if (!conversations.length) {
        noteGood = false;
        note = found?.error ?? 'I couldn’t check Messages. Your draft is still here.';
      } else if (
        conversations.length === 1 &&
        !conversations[0].confirm &&
        active &&
        !left &&
        (!original || front?.pid === original)
      ) {
        if (title && original) {
          const now = await shell<string>('pill_title', { pid: original });
          if (!current()) return;
          if (now?.trim() !== title || front?.pid !== original || left) return show();
        }
        return openDraft('messages', false, conversations[0], true);
      }
    }
    show();
    if (conversation) {
      script = answer.speech?.trim() || (steps.length ? '' : result);
      if (here && steps.length && !held && !recording && (shapes.length || (speak && script))) {
        void present(speak);
      }
      if (here && speak && spoken.enabled && !held && !recording) {
        if (!markedRequest && chat) thread.remember(seen.pid, title, chat);
        // A withheld summary must never cause the full answer to play automatically.
        if (!steps.length && answer.speech?.trim()) void spoken.play(script);
      }
    }
  }

  /** The user's answer to "may Uuli look": yes turns the switch on, then the ask goes on. */
  async function decide(yes: boolean) {
    const m = asking;
    asking = null;
    if (!m) return;
    if (yes) {
      const current = asks.start();
      const saved = await post<{ ok: boolean; error?: string }>({ on: true });
      if (!current()) return;
      if (!saved?.ok) return fail(saved?.error);
    } else {
      withWindow = false;
      if (marks.length || m === 'form') {
        marks = [];
        targetPid = undefined;
        return fail('Uuli did not use the window or send your request.');
      }
    }
    await go(m, true);
  }

  /** The shell's answer to a marked region: its picture is taken now, with the pill out of it. */
  async function marked(region: Region | null) {
    picking = false;
    if (!region?.marks?.length) return focusLine();
    busy = 'looking';
    pastePermission = null;
    retryLook = null;
    note = '';
    const current = asks.start();
    await shell('pill_cloak', { on: true });
    // A frame for the pill to leave the screen before the picture.
    await new Promise((r) => setTimeout(r, 60));
    const target = regions.length
      ? regionTarget
      : following
        ? pictured
        : await captureTarget(front?.pid);
    if (!current()) {
      await shell('pill_cloak', { on: false });
      return;
    }
    const got = await post<LookAnswer>({
      action: 'look',
      context: { app: front?.app, bundle: front?.bundle },
      marks: region.marks,
      looks: regions.map((r) => r.id),
      rect: { x: region.x, y: region.y, width: region.width, height: region.height }
    });
    await shell('pill_cloak', { on: false });
    // Cleared meanwhile: the look is taken back.
    if (!current()) return void (got?.look && forget(pictures(got).map((r) => r.id)));
    busy = null;
    if (got?.need === 'switch') {
      const yes = await askOnce(current);
      if (yes && current()) return marked(region);
      return;
    }
    if (!got?.look) return lookFailed(got, 'region');
    regionTarget = target;
    regions = [...regions, ...pictures(got)];
    if (!left) await focusLine();
  }

  /** Marking a region is itself the ask to look, so the switch is offered right there. */
  function askOnce(current: () => boolean): Promise<boolean> {
    return new Promise((done) => {
      onceAnswer = async (yes) => {
        onceAnswer = null;
        if (yes) {
          const saved = await post<{ ok: boolean; error?: string }>({ on: true });
          if (!current()) return done(false);
          if (!saved?.ok) {
            fail(saved?.error);
            return done(false);
          }
        }
        done(yes);
      };
    });
  }

  async function pick() {
    if (busy || recording || picking || asking || onceAnswer || regions.length >= MOST_REGIONS)
      return;
    picking = inShell();
    if ((await shell('pill_pick')) === null && !inShell()) {
      noteGood = false;
      note = 'Drawing on the screen works in the Uuli app.';
    }
  }

  function dropRegion(id: string) {
    regions = regions.filter((r) => r.id !== id);
    void forget([id]);
  }

  /**
   * "Put it in", on the user's click and nothing else, and only while the app the answer is about
   * is still in front. The pill then closes and the row says where the words went.
   */
  async function insert() {
    if (recording || !result || markedAnswer) return;
    pastePermission = null;
    retryLook = null;
    const why = whyNotPut(front, seen);
    if (why || !seen.bundle) {
      noteGood = false;
      note = why ?? '';
      return;
    }
    const current = asks.start();
    busy = 'pasting';
    // The keys go back to the app first, or the paste would land in the pill.
    await shell('pill_release');
    await new Promise((r) => setTimeout(r, 120));
    if (!current()) return;
    // The core checks the app in front again before it presses a key.
    const answer = await pasteThroughPill({ bundle: seen.bundle, text: result });
    if (!current()) return;
    busy = null;
    ({ ok: noteGood, note } = putNote(answer, seen.app ?? 'the app', appName));
    if (answer === 'denied') {
      pastePermission = 'accessibility';
      note = `macOS denied ${appName} access to the typing field. In Accessibility, turn on ${appName}. Already on? Remove that entry, then drag this copy from Finder into the list. Your draft is on the clipboard.`;
    } else if (answer === 'automation') {
      pastePermission = 'automation';
    }
    if (noteGood) done(`In ${seen.app ?? 'the app'}, not sent`);
    else {
      left = false;
      setOpen(true);
    }
  }

  function findMessages(spoken = false) {
    return post<{ matches?: MessageThread[]; error?: string }>({
      action: 'message-threads',
      spoken,
      instruction: asked,
      names: recipients
    });
  }

  async function openDraft(
    target: Destination,
    place = false,
    conversation?: MessageThread,
    fresh = false
  ) {
    if (busy || held || recording || (!result.trim() && !attachment)) return;
    if (attachment && chatApps[target]) return;
    const pid = place ? front?.pid : undefined;
    if (place && (!pid || !choosingChat || target !== destination || !canPlace(target, front)))
      return;
    const draft = result.trim() ? result : '';
    const picture = attachment;
    const original = front?.pid;
    const current = asks.start();
    busy = 'pasting';
    stopReply();
    hideInk();
    const checked = draft
      ? await post<{ ok: boolean }>({ action: 'check-draft', text: draft })
      : { ok: !!picture };
    if (!current()) return;
    if (conversation && !fresh) {
      const updated = await findMessages();
      if (!current()) return;
      const match = updated?.matches?.find((c) => c.thread === conversation?.thread);
      if (
        !match ||
        match.label !== conversation.label ||
        match.handles.length !== conversation.handles.length ||
        !match.handles.every((h) => conversation?.handles.includes(h))
      ) {
        conversations = [];
        return fail('The people in this conversation changed or are unavailable. Ask again.');
      }
      conversation = match;
    }
    if (!checked?.ok)
      return fail('Check the draft for private codes or shorten it, then try again.');
    await shell('pill_release');
    if (!current()) return;
    if (conversation && (front?.pid !== original || (fresh && left)))
      return fail('The app changed. Your draft is still here.');
    const outcome = await shell<
      | 'ready'
      | 'failed'
      | 'occupied'
      | 'copied'
      | 'unconfirmed'
      | 'access'
      | 'thread'
      | 'focus'
      | 'caption'
    >('pill_compose', {
      destination: target,
      text: draft,
      pid,
      attachment: picture || undefined,
      conversation: conversation
        ? {
            thread: conversation.thread,
            handles: conversation.handles,
            names: conversation.names
          }
        : undefined
    });
    if (!current()) return;
    busy = null;
    left = false;
    if (outcome === 'access')
      return fail(
        'Uuli needs Accessibility access to put a draft in the chat. Your draft is still here.'
      );
    if (outcome === 'thread')
      return fail('I couldn’t verify the open conversation. Your draft is still here.');
    if (outcome === 'focus')
      return fail('Click the empty message box in that chat, then try again here.');
    if (outcome === 'caption')
      return fail(
        'The picture is in Messages. Check the caption. If it’s missing, use Copy caption and paste it there.'
      );
    if (outcome === 'occupied')
      return fail('I couldn’t confirm the Messages box was empty. I left it alone.');
    if (outcome === 'copied')
      return fail('Picture copied. Press Command V in the conversation, then review and send.');
    if (outcome === 'unconfirmed')
      return fail(
        'Check Messages for the picture. If the box is empty, press Command V to paste it.'
      );
    if (outcome !== 'ready') {
      if (conversation)
        return fail(
          'I couldn’t confirm the draft in Messages. Check the conversation before trying again.'
        );
      return fail(
        place
          ? 'Check the message box. If it’s empty, use Copy and paste the draft yourself.'
          : `Couldn’t open ${labels[target]}. Your draft is still here.`
      );
    }
    if (conversation) {
      note = '';
      return done('Review in Messages. You press Send.');
    }
    destination = target;
    choosingChat = !!chatApps[target] && !place;
    if (choosingChat) {
      note = '';
      settled = false;
      setOpen(true);
    } else {
      done(place ? 'Draft placed. You send it.' : 'Review and send in the composer');
    }
  }

  async function fill() {
    if (!form || busy || recording) return;
    const { id, values } = form;
    const count = values.filter(Boolean).length;
    form = null;
    const current = asks.start();
    busy = 'pasting';
    await shell('pill_release');
    if (!current()) return releaseEditor({ id });
    const response = await post<{ filled?: number; error?: string }>({
      action: 'fill',
      editor: id,
      values
    });
    if (!current()) return;
    busy = null;
    result = '';
    if (response?.filled !== count)
      return fail(
        response?.error ||
          'Filled ' +
            (response?.filled ?? 0) +
            ' of ' +
            count +
            '. Check the form before trying again.'
      );
    done('Filled ' + count + ' fields');
  }

  async function openChat() {
    if (savingChat || busy || held || recording) return;
    if (!chat && exchange) {
      const id = exchange;
      savingChat = true;
      const saved = await post<{ chat?: string; error?: string }>({
        action: 'continue-screen',
        exchange: id
      });
      if (exchange !== id) return;
      savingChat = false;
      if (!saved?.chat)
        return fail(saved?.error ?? 'I couldn’t start a chat. Your answer is still here.');
      chat = saved.chat;
      followable = false;
      if (held || recording || busy || !open) return;
    }
    if (!chat) return;
    void shell('pill_chat', { id: chat });
    away();
  }

  async function copyPicture() {
    if (!attachment) return;
    try {
      const bytes = Uint8Array.from(atob(attachment), (c) => c.charCodeAt(0));
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })
      ]);
      noteGood = true;
      note = 'Picture copied. Paste it in the conversation you choose.';
    } catch {
      fail('Couldn’t copy the picture. Try opening it in Messages or Email.');
    }
  }

  async function copy() {
    if (recording) return;
    const current = asks.start();
    pastePermission = null;
    retryLook = null;
    try {
      await navigator.clipboard.writeText(transcript || result);
    } catch {
      if (!current()) return;
      return fail('Could not copy. Select the words to copy them.');
    }
    if (!current()) return;
    choosingChat = false;
    noteGood = true;
    note = 'Copied.';
    void shell('pill_release');
    done('Copied');
  }

  let meter: ReturnType<typeof setTimeout> | undefined;

  function dismissDictation(id: number) {
    if (dictationId !== id || (held && held.id !== id)) return;
    dictationId = null;
    cancelVoice();
    // Keep any typed request that was already in the pill.
    note = flash = '';
    pastePermission = null;
    settled = true;
    waiting = false;
    fold();
  }

  function cancelVoice() {
    clearTimeout(timeout);
    clearInterval(countdown);
    if (held) {
      void nativeAudio(held, 'cancel');
      voiceState(held.trace, held.kind, 'cancelled');
      if (held.draw) void shell('pill_pick', { draw: false, cancel: true });
      void held.editor?.then(releaseEditor);
      held.marks.resolve(null);
      held = null;
    }
    clearTimeout(meter);
    pressingMic = false;
    preview = '';
    if (!transcribing) listener?.cancel();
    listener = null;
    starting = listening = transcribing = false;
    level = 0;
  }

  async function nativeAudio(
    h: Hold,
    action: 'start' | 'status' | 'finish' | 'recover' | 'cancel'
  ) {
    const data = await shell<ArrayBuffer | number[]>('pill_audio', { id: h.id, action });
    return data ? new Uint8Array(data) : new Uint8Array([micState.unavailable]);
  }

  async function captureEditor(h: Hold): Promise<Editor | null> {
    // Capture the original field at key-down, including search and rename
    // fields. Never look for a new destination after recording.
    const native = post<Editor>({ action: 'cursor', context: h.target }, h.trace);
    if (!h.target?.own) return native;
    const composer = await holdComposer().catch(() => null);
    if (composer) {
      void native.then(releaseEditor);
      voiceState(h.trace, 'dictation', 'composer-ready');
      return { composer };
    }
    const editor = await native;
    if (!editor?.id) voiceState(h.trace, 'dictation', 'composer-unavailable');
    return editor;
  }

  let speechSetup = $state('');
  async function warmSpeech(source: Hold | Listener, trace?: string) {
    type Progress = { downloading?: boolean; bytes: number; total: number };
    let state = await post<Progress>({ action: 'prepare-speech' }, trace);
    while (source === held || source === listener) {
      if (!state?.downloading) {
        speechSetup = '';
        return;
      }
      speechSetup = 'Voice setup ' + Math.floor((100 * state.bytes) / state.total) + '%';
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (source !== held && source !== listener) return;
      state = await post<Progress>({ action: 'speech-progress' }, trace);
    }
  }

  async function beginHold(h: Hold) {
    speechSetup = '';
    starting = true;
    reconnecting = false;
    micPermission = false;
    settled = false;
    note = flash = '';
    pastePermission = retryLook = null;
    setOpen(true);
    const start = nativeAudio(h, 'start');
    // Never wait for speech weights before recording or releasing the shortcut.
    void warmSpeech(h, h.trace);
    if (platform.voiceControl && h.kind === 'agent')
      void post({ action: 'prepare-decision' }, h.trace);
    voiceState(h.trace, h.kind, 'opening');
    void shell('pill_keys', {
      voice: true,
      quiet: true
    });
    if (h.kind === 'dictation' && !warpDictation(h)) h.editor = captureEditor(h);
    const opened = performance.now();
    let attempt = 0;
    let retry = 0;
    let sawFrame = false;
    let everLive = false;
    let waitingSince = opened;
    async function check() {
      if (h !== held || h.released) return;
      const {
        status,
        cause,
        firstFrame,
        partial,
        attempt: current
      } = micProgress(await nativeAudio(h, 'status'));
      if (h !== held || h.released) return;
      const changed = current !== attempt;
      if (changed) {
        attempt = current;
        sawFrame = false;
      }
      const ms = performance.now() - opened;
      if (firstFrame !== undefined && !sawFrame) {
        sawFrame = true;
        voiceState(h.trace, h.kind, 'first-frame', { ms: firstFrame });
      }
      const nextRetry = current + Number(status === micState.retrying);
      if (cause && nextRetry > retry && nextRetry > 0) {
        retry = nextRetry;
        voiceState(h.trace, h.kind, cause, { ms });
      }
      reconnecting = status === micState.retrying || (status === micState.opening && current > 0);
      if (status === micState.permission && !micPermission)
        voiceState(h.trace, h.kind, 'permission');
      if (micPermission) waitingSince = performance.now();
      micPermission = status === micState.permission;
      if (status === micState.live) {
        if (!everLive || starting || changed) {
          if (current) voiceState(h.trace, h.kind, 'recovered', { ms });
          voiceState(h.trace, h.kind, 'live', { ms });
        }
        everLive = true;
        waitingSince = performance.now();
        starting = false;
        listening = hasSignal = true;
        if (!h.draw && h.kind === 'agent' && h.target && !h.target.own) {
          h.draw = true;
          voiceState(h.trace, h.kind, 'drawing');
          void shell('pill_pick', { draw: true });
        }
        meter = setTimeout(check, 250);
        return;
      }
      if (reconnecting) {
        starting = true;
        listening = false;
      }
      if (
        status === micState.interrupted ||
        status === micState.stalled ||
        status === micState.disconnected ||
        status === micState.denied ||
        status === micState.unavailable ||
        (!micPermission && performance.now() - waitingSince > 10000)
      ) {
        voiceState(h.trace, h.kind, status === micState.opening ? 'timeout' : micReason(status), {
          ms: performance.now() - opened
        });
        if (everLive || partial) {
          void endHold(h, true);
          return;
        }
        cancelVoice();
        micError = micMessage(status === micState.opening ? micState.silent : status, appName);
        fail(micError);
        return;
      }
      meter = setTimeout(check, micPermission ? 180 : 40);
    }
    await start;
    await check();
  }

  async function endHold(h: Hold, recover = false) {
    clearInterval(countdown);
    h.released = true;
    clearTimeout(meter);
    clearTimeout(timeout);
    starting = listening = false;
    transcribing = true;
    if (h.draw) {
      void shell('pill_pick', { draw: false });
      timeout = setTimeout(() => h.marks.resolve(null), 2500);
    } else h.marks.resolve([]);
    let decoded = false;
    try {
      // Key-up may beat the first status poll. Always collect the native recording.
      const bytes = await nativeAudio(h, recover ? 'recover' : 'finish');
      if (h !== held) return;
      if (bytes.length <= 1) {
        cancelVoice();
        voiceState(h.trace, h.kind, micReason(bytes[0]));
        micError = micMessage(bytes[0], appName);
        return fail(micError);
      }
      const { partial, audio } = recordingPayload(bytes);
      if (partial) voiceState(h.trace, h.kind, 'partial');
      const samples = await monoSamples(audio);
      decoded = true;
      if (h !== held) return;
      const speech = hasSpeech(samples);
      if (h.trace)
        voiceState(h.trace, h.kind, speech ? 'captured' : 'no-speech', {
          signal: signalBand(samples)
        });
      const words = speech
        ? (await transcribe(samples, { dictation: h.kind === 'dictation', trace: h.trace })).trim()
        : '';
      if (h !== held) return;
      transcribing = false;
      if ((partial || recover) && words) {
        // Never paste or act on incomplete speech.
        clearTimeout(timeout);
        void h.editor?.then(releaseEditor);
        held = null;
        transcript = words;
        micPermission = false;
        left = false;
        return fail(
          partial
            ? 'Audio was interrupted. Review the transcript before copying.'
            : 'Recording stopped at 10 minutes. Your transcript is ready to copy.'
        );
      }
      await finishHold(h, words);
    } catch (error) {
      if (h !== held) return;
      cancelVoice();
      voiceState(h.trace, h.kind, decoded ? 'transcription-failed' : 'decode-failed');
      fail(
        error instanceof SpeechModelError
          ? error.message
          : 'Uuli could not transcribe that recording. Try again.'
      );
    }
  }

  function shortcut(kind: Hold['kind'], down: boolean, target: Front | null, id: number) {
    if (!down) {
      const h = held;
      if (!h || h.id !== id || h.kind !== kind || h.released) return;
      if (h.kind === 'agent' && h.target?.pid && h.target.pid !== target?.pid) {
        cancelVoice();
        voiceState(h.trace, h.kind, 'target-changed');
        return fail('Recording stopped. Try again in the original window.');
      }
      if (h.kind === 'dictation' && h.target?.pid !== target?.pid) h.targetMoved = true;
      void endHold(h);
      return;
    }
    const trace = voiceID();
    voiceState(trace, kind, 'shortcut');
    clearTimeout(noticeTimer);
    shortcutNotice = '';
    if (held || recording || busy || picking || asking || onceAnswer || dragging || savingChat) {
      voiceState(trace, kind, 'shortcut-busy');
      shortcutNotice = transcribing ? 'Finishing transcription…' : 'HUD busy. Try again shortly.';
      noticeTimer = setTimeout(() => (shortcutNotice = ''), 1600);
      return;
    }
    notifications = false;
    compactReply = false;
    suggestion = null;
    if (
      kind === 'agent' &&
      (text.trim() ||
        form ||
        regions.length ||
        (mode === 'compose' && (result || attachment) && !settled))
    ) {
      voiceState(trace, kind, 'shortcut-busy');
      fail('Finish or clear the open request first.');
      return;
    }
    stopReply();
    if (kind === 'dictation') {
      thread.clear();
      followable = false;
    }
    dictationId = kind === 'dictation' ? id : null;
    const h: Hold = {
      trace,
      id,
      kind,
      target,
      draw: false,
      released: false,
      marks: Promise.withResolvers<Strokes | null>()
    };
    choosingMic = false;
    micChoice = '';
    held = h;
    remaining = HOLD_SECONDS;
    const deadline = performance.now() + HOLD_SECONDS * 1000;
    // Renew the local recognizer only while the shortcut is still held.
    let warmUntil = performance.now() + 100_000;
    countdown = setInterval(() => {
      const now = performance.now();
      remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
      if (!speechSetup && now >= warmUntil && remaining > 0 && held === h && !h.released) {
        warmUntil = now + 100_000;
        void warmSpeech(h, h.trace);
      }
    }, 500);
    timeout = setTimeout(() => {
      if (held === h && !h.released) {
        voiceState(h.trace, h.kind, 'timeout');
        void endHold(h, true);
      }
    }, HOLD_SECONDS * 1000);
    void beginHold(h);
  }

  async function finishHold(h: Hold, words: string) {
    const paths = await h.marks.promise;
    clearTimeout(timeout);
    if (h !== held) return;
    if (h.draw && !paths) voiceState(h.trace, h.kind, 'drawing-timeout');
    if (!paths || !words.trim()) {
      cancelVoice();
      return fail(
        !paths ? 'Drawing cancelled.' : 'No speech detected. Try again after the higher note.'
      );
    }
    if (h.kind === 'dictation') {
      const backup = await post<{ copied: boolean }>(
        { action: 'copy-dictation', text: words },
        h.trace
      );
      if (h !== held) return;
      const copied = backup?.copied === true;
      const recovery = copied
        ? 'Copied. Press Command V where you want the text.'
        : 'Use Copy transcript to paste it yourself.';
      if (warpDictation(h)) {
        const posted =
          !h.targetMoved && (await shell<boolean>('pill_warp', { id: h.id, text: words }));
        if (h !== held) return;
        held = null;
        transcript = words;
        voiceState(h.trace, h.kind, posted ? 'unverified' : 'insert-failed');
        if (posted)
          return done(copied ? 'Copied · Check Warp input' : 'Check Warp · Not copied', false);
        return fail('Uuli couldn’t type in the original Warp prompt. ' + recovery);
      }
      const editor = await h.editor;
      if (h !== held) return;
      if (editor?.composer) {
        if (h.targetMoved) editor.composer.cancel();
        const result = h.targetMoved ? 'moved' : await editor.composer.deliver(words);
        if (h !== held) return;
        held = null;
        transcript = result === 'inserted' && copied ? '' : words;
        if (result === 'inserted') {
          voiceState(h.trace, h.kind, 'composer-inserted');
          preview = '';
          return done(copied ? 'Dictated and copied' : 'Dictated · Not copied');
        }
        voiceState(h.trace, h.kind, result === 'moved' ? 'target-changed' : 'unverified');
        return fail(
          (result === 'moved'
            ? 'The original chat or cursor changed. '
            : 'Check the chat draft before pasting. ') + recovery
        );
      }
      const response = editor?.id
        ? await post<{ ok?: boolean; error?: string }>(
            {
              action: 'dictate',
              editor: editor.id,
              text: words
            },
            h.trace
          )
        : null;
      if (h !== held) return;
      held = null;
      transcript = response?.ok && copied ? '' : words;
      if (response?.ok) {
        preview = '';
        return done(copied ? 'Dictated and copied' : 'Dictated · Not copied');
      }
      if (editor?.reason === 'denied') {
        pastePermission = 'accessibility';
        return fail(recovery + ' ' + accessHelp);
      }
      const problem =
        response?.error || editor?.error || 'Check the original field before pasting.';
      return fail(problem + ' ' + recovery);
    }
    const control = platform.voiceControl && !paths.length ? windowRequest(words) : null;
    if (control) {
      transcribing = true;
      if (devProfile === 'daily') void post({ action: 'window-test', instruction: words }, h.trace);
      const started = performance.now();
      const status = await shell<string>('pill_window', { id: h.id, ...control });
      const result =
        status === 'applied' ||
        status === 'blocked' ||
        status === 'mismatch' ||
        status === 'unsupported' ||
        status === 'limited' ||
        status === 'ambiguous' ||
        status === 'missing' ||
        status === 'permission'
          ? status
          : 'failed';
      voiceState(h.trace, h.kind, `window-${result}`, { ms: performance.now() - started });
      if (h !== held) return;
      transcribing = false;
      held = null;
      reset();
      if (result === 'applied') return done(windowLabels[control.action]);
      if (result === 'permission') {
        pastePermission = 'accessibility';
        return fail(accessHelp);
      }
      if (control.action === 'minimize-all') {
        if (result === 'unsupported') return done('No windows to minimize');
        if (result === 'limited') return fail('Some windows couldn’t be minimized.');
        if (result === 'blocked') return fail('Stopped minimizing windows.');
        return fail('I couldn’t minimize the windows.');
      }
      if (result === 'missing') return fail('I couldn’t find that app running.');
      if (result === 'ambiguous')
        return fail('More than one match. Bring the window you want forward and ask again.');
      if (result === 'mismatch') return fail('Bring that app to the front and try again.');
      if (result === 'limited') return fail('That window didn’t fit the requested size.');
      if (result === 'blocked')
        return fail('Focus changed or the request was cancelled. Try again.');
      if (result === 'unsupported')
        return fail(
          'I need a standard window that supports that action. Check for an open dialog.'
        );
      return fail('I couldn’t confirm the window change.');
    }
    const request = platform.voiceControl && !paths.length ? launchRequest(words) : null;
    if (request) {
      transcribing = true;
      const answer = await post<{ decision: string; bytes?: number; total?: number }>(
        { action: 'launch', instruction: words },
        h.trace
      );
      if (h !== held) return;
      const started = performance.now();
      const response =
        answer?.decision === 'open'
          ? await shell<string | { opened: string } | AppPrompt>('pill_launch', {
              id: h.id,
              name: request.name,
              placement: request.placement,
              suggestOnly: request.suggestOnly,
              heard: request.heard
            })
          : answer?.decision;
      const prompt =
        response && typeof response === 'object' && 'apps' in response ? response : null;
      const opened =
        response && typeof response === 'object' && 'opened' in response ? response.opened : null;
      const status = prompt ? 'suggested' : opened ? 'opened' : response;
      if (answer?.decision === 'open') {
        const result =
          status === 'placement-failed' ||
          status === 'placement-permission' ||
          status === 'placement-limited'
            ? 'failed'
            : status === 'opened' ||
                status === 'missing' ||
                status === 'suggested' ||
                status === 'ambiguous' ||
                status === 'blocked' ||
                status === 'failed'
              ? status
              : 'bridge-failed';
        voiceState(h.trace, h.kind, `launch-${result}`, { ms: performance.now() - started });
      }
      if (h !== held) return;
      transcribing = false;
      held = null;
      reset();
      if (status === 'placement-permission') {
        pastePermission = 'accessibility';
        return fail(accessHelp);
      }
      if (status === 'placement-failed')
        return fail('The app opened, but I couldn’t place its window here.');
      if (status === 'placement-limited')
        return fail('The window couldn’t fit the requested space.');
      if (status === 'opened') {
        const where = request.placement?.replace('-', ' ');
        return done('Opened ' + (opened ?? request.name) + (where ? ' · ' + where : ''));
      }
      if (prompt) {
        suggestion = { ...prompt, id: h.id, trace: h.trace };
        appFilter = '';
        const heard = '“' + prompt.heard + '”';
        const options =
          prompt.saved === null ? prompt.candidates : [prompt.saved, ...prompt.candidates];
        // Same app label from two vendors? Show their identifiers in the picker.
        const names = options.map((index) => prompt.apps[index].name.toLowerCase());
        choosingApp = !options.length || new Set(names).size !== names.length;
        if (prompt.saved !== null)
          return fail('I found a closer match for ' + heard + '. Which app should I remember?');
        const intro = prompt.previous
          ? 'I can’t find ' + prompt.previous + ' anymore.'
          : 'I heard ' + heard + '.';
        if (choosingApp) return fail(intro + ' Which app did you mean?');
        return fail(intro + ' Did you mean ' + prompt.apps[prompt.candidates[0]].name + '?');
      }
      if (status === 'ambiguous') return fail('More than one app matches. Say the full app name.');
      if (status === 'missing')
        return fail('I couldn’t find that app. Try its name from Applications.');
      if (status === 'uncertain')
        return fail('Did you want me to open an app? Try “Open” and its name.');
      if (status === 'downloading' && answer?.total) {
        return fail(
          'Downloading voice controls (' +
            Math.floor((answer.bytes ?? 0) / 1000000) +
            ' of ' +
            Math.ceil(answer.total / 1000000) +
            ' MB). Ask again when ready.'
        );
      }
      if (status === 'unavailable' || !status)
        return fail('Local app commands aren’t ready. Try again in a moment.');
      return fail(
        status === 'blocked' ? 'App request cancelled.' : 'I couldn’t confirm that the app opened.'
      );
    }
    if (
      devProfile === 'daily' &&
      !paths.length &&
      words.length <= 180 &&
      /\b(open|launch|start|switch|bring|activate|pull up|go to|jump to)\b/i.test(words)
    )
      void post({ action: 'launch-miss', instruction: words }, h.trace);
    held = null;
    if (!following) reset(true);
    voiced = true;
    text = words;
    marks = paths;
    targetPid = h.target?.own ? undefined : h.target?.pid;
    await go('agent', false, h.trace);
  }

  async function acceptSuggestion(index: number, remember = true) {
    const pending = suggestion;
    const chosen = pending?.apps[index];
    if (!pending || !chosen || busy || held) return;
    const current = asks.start();
    suggestion = null;
    note = '';
    busy = 'looking';
    const started = performance.now();
    if (choosingApp) await shell('pill_release');
    if (!current()) return;
    const status = await shell<string>('pill_launch', {
      id: pending.id,
      name: pending.heard,
      pick: { index, remember }
    });
    if (!current()) return;
    voiceState(
      pending.trace,
      'agent',
      status === 'opened' || status === 'not-saved' ? 'launch-opened' : 'launch-failed',
      {
        ms: performance.now() - started
      }
    );
    reset();
    if (status === 'opened')
      return done('Opened ' + chosen.name + (remember ? ' · Remembered' : ''));
    if (status === 'not-saved')
      return fail('Opened ' + chosen.name + ', but I couldn’t save your choice.');
    if (status === 'placement-permission') {
      pastePermission = 'accessibility';
      return fail(accessHelp);
    }
    if (status === 'placement-failed' || status === 'placement-limited')
      return fail('The app opened, but I couldn’t place its window here.');
    fail('I couldn’t confirm that app. Ask again using its full name.');
  }

  async function toggleVoice() {
    if (held || busy || picking || asking || onceAnswer || transcribing || dragging) return;
    if (starting) return cancelVoice();
    if (listening && listener) return stopListening(listener);
    notifications = false;
    choosingMic = false;
    micChoice = '';
    stopReply();
    compactReply = false;
    const mic = new Listener();
    listener = mic;
    hasSignal = false;
    noSignal = false;
    starting = true;
    pastePermission = null;
    retryLook = null;
    settled = false;
    note = '';
    setOpen(true);
    const pressed = performance.now();
    try {
      // Ask for the microphone in the press itself. Taking the keys can finish later.
      const capture = mic.start('pill', (words) => {
        if (listener !== mic || !listening) return;
        preview = words;
        void tick().then(() => {
          if (input && preview) input.scrollLeft = input.scrollWidth;
        });
      });
      speechSetup = '';
      void warmSpeech(mic);
      void shell('pill_keys', { voice: true });
      await capture;
    } catch (error) {
      if (listener !== mic) return mic.cancel();
      cancelVoice();
      noteGood = false;
      micError =
        error instanceof MicrophoneError
          ? error.message
          : 'Uuli could not use the microphone. Allow it in System Settings, Privacy & Security, Microphone.';
      note = micError;
      return;
    }
    // Escape or hiding the display can happen while macOS asks for permission.
    if (listener !== mic) return mic.cancel();
    starting = false;
    listening = true;
    const opened = performance.now();
    // Recording has already started. Only the ready cue waits for a live sample.
    function measure() {
      level = mic.level();
      if (!hasSignal && level > 0) {
        hasSignal = true;
        noSignal = false;
        mic.signalReady();
        if (import.meta.env.DEV) {
          console.debug('Pill microphone startup (ms)', {
            recorder: Math.round(opened - pressed),
            firstSample: Math.round(performance.now() - pressed)
          });
        }
      } else if (!hasSignal && performance.now() - opened > 3000) noSignal = true;
      meter = setTimeout(measure, hasSignal || noSignal ? 60 : 16);
    }
    measure();
  }

  // Start on press. Keep keyboard activation and the second click to stop.
  // Keep the mic under the pointer through the press. Its release checks
  // whether the pointer is still over the button before moving the controls.
  let pressingMic = $state(false);
  let startedOnPress = false;
  function micDown(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return;
    startedOnPress = !recording;
    if (!startedOnPress) return;
    pressingMic = true;
    (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
    void toggleVoice();
  }

  function micUp(e: PointerEvent) {
    if (!startedOnPress || !e.isPrimary) return;
    const button = e.currentTarget as HTMLButtonElement;
    if (!button.contains(document.elementFromPoint(e.clientX, e.clientY))) cancelVoice();
    pressingMic = false;
  }

  /** Stop and put what Whisper heard on the line for review. */
  async function stopListening(mic: Listener) {
    clearTimeout(meter);
    listening = false;
    transcribing = true;
    level = 0;
    try {
      const heard = await mic.stop();
      if (listener !== mic) return;
      if (heard.trim()) {
        voiced = true;
        text = [text.trimEnd(), heard.trim()].filter(Boolean).join(' ');
      }
    } catch (error) {
      mic.cancel();
      if (listener !== mic) return;
      noteGood = false;
      if (preview) text = line;
      note = preview
        ? 'Uuli kept the live text. Check it before asking.'
        : error instanceof SpeechModelError
          ? error.message
          : 'Uuli could not hear that. Try again.';
    }
    preview = '';
    listener = null;
    transcribing = false;
    await focusLine();
  }

  // A press on the pill's own row: a click opens the line, a drag moves the pill.
  let press: { x: number; y: number; closed: boolean } | null = null;
  function rowDown(e: PointerEvent) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input')) return;
    press = { x: e.screenX, y: e.screenY, closed: !open };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function rowMove(e: PointerEvent) {
    if (!press || !isDrag(press, { x: e.screenX, y: e.screenY })) return;
    press = null;
    void shell('pill_drag');
  }
  function rowUp() {
    if (!press) return;
    // Hover can unfold the pill between pressing the mark and releasing it.
    const { closed } = press;
    press = null;
    // A click on the bare mark, before the pill has opened, is the click on the microphone
    // that takes its place. With something already in the pill, it opens to that.
    if (closed && counts.decisions > 0) {
      notifications = true;
      setOpen(true);
      return;
    }
    if (closed && !recording && !busy && !result && !note && !text && !asking) {
      void toggleVoice();
    } else void focusLine();
  }

  // The observer and an entering sphere share the same placement request.
  let placement: { width: number; height: number; ready: Promise<unknown> } | undefined;
  function fitPanel(rect: DOMRect) {
    const width = Math.ceil(rect.width);
    const height = Math.ceil(rect.height);
    if (placement?.width !== width || placement.height !== height) {
      placement = { width, height, ready: shell('pill_size', { width, height }) };
    }
    return placement.ready;
  }

  // The webview stays anchored while AppKit opens the clip around the row.
  // Give the sphere one starting transform and let CSS handle a quick release
  // from wherever it is, without cancelling and restarting the animation.
  function grow(mark: HTMLDivElement) {
    if (still) return;
    const panel = mark.parentElement!;
    const rect = panel.getBoundingClientRect();
    const { width, height } = rect;
    const idle = idleCentre(edge, slot, Math.ceil(width), Math.ceil(height), window.screen);
    const dx = idle.x - width / 2;
    const dy = idle.y - (mark.offsetTop + mark.offsetHeight / 2);
    mark.dataset.waiting = '';
    mark.style.transform = `translate(${dx}px, ${dy}px) scale(0.5)`;
    void fitPanel(rect).then(() => {
      if (!mark.isConnected) return;
      // Commit the resting position before enabling the transition.
      mark.getBoundingClientRect();
      delete mark.dataset.waiting;
      mark.style.removeProperty('transform');
    });
  }

  onMount(() => {
    void fetch('/api/pill')
      .then((r) => r.json())
      .then((s) => {
        if (s.on && inShell()) void post({ action: 'prepare-vision' });
        if (s.asked && !s.on && !open && !held) withWindow = false;
      })
      .catch(() => {});
    let receivedFront = false;
    let receivedAnchor = false;
    let receivedCancel = false;
    const unlisten = listen({
      front: (f) => {
        receivedFront = true;
        if (held?.kind === 'dictation' && held.target?.pid !== f?.pid) held.targetMoved = true;
        // Another app came forward: what is open here was about the one before.
        if (front && f && f.bundle !== front.bundle) {
          if (
            held?.kind === 'agent' &&
            held.target?.pid &&
            held.target.pid !== f.pid &&
            !held.released
          )
            cancelVoice();
          if (!(choosingChat && destination && canPlace(destination, f))) away(true);
        }
        front = f;
        if (choosingChat && destination && canPlace(destination, f)) {
          settled = false;
          setOpen(true);
        }
      },
      hover,
      anchor: (e, position) => {
        receivedAnchor = true;
        edge = e;
        slot = position;
      },
      region: (r) => void marked(r),
      open: () => void focusLine(),
      cancel: (ticket) => {
        if (ticket === cancelTicket && canCancel) cancelPill();
      },
      interruptHold: (id) => {
        if (held?.id === id && !held.released) cancelPill();
      },
      cancelChanged: (binding) => {
        receivedCancel = true;
        cancelKey = binding;
      },
      voice: shortcut,
      pressure: (pressure) => {
        void post({ action: 'memory-pressure', pressure });
      },
      ink: (visible) => {
        if (!visible && ink && presenting) stopReply();
        if (visible && !ink) voiceState(drawingTrace, 'pill', 'drawing-visible');
        ink = visible;
      },
      drawn: (paths) => {
        if (!held?.draw) return;
        voiceState(held.trace, held.kind, paths ? 'drawn' : 'drawing-cancelled');
        if (!paths) return close();
        held.marks.resolve(paths);
      },
      hide: () => {
        dragging = picking = over = false;
        if (exchange) return close();
        cancelVoice();
        fold();
      },
      dragging: (active) => {
        dragging = active;
        if (active) {
          over = false;
          setOpen(pinned && open);
        }
      },
      away
    });
    const stopReady = onPillReady((s) => {
      if (!receivedCancel) cancelKey = s.cancel ?? 'Escape';
      spoken.restore(s.speakReplies === true);
      if (typeof s.displays === 'number')
        voiceState(voiceID(), 'pill', 'display-count', { displays: s.displays });
      if (!receivedAnchor) {
        edge = s.edge;
        slot = s.slot ?? 2;
      }
      if (!receivedFront) front = s.front;
    });
    // In a browser there is no pointer watcher: the page stays open to be looked at.
    if (!inShell()) open = true;

    const keys = (e: KeyboardEvent) => {
      if (e.repeat || !cancelShortcutMatches(e, cancelKey)) return;
      e.preventDefault();
      cancelPill();
    };
    window.addEventListener('keydown', keys);

    // The window is the size of what is drawn, so the pill covers nothing it does not show.
    const size = new ResizeObserver(() => {
      if (root) void fitPanel(root.getBoundingClientRect());
    });
    if (root) size.observe(root);
    return () => {
      clearTimeout(opening);
      clearTimeout(closing);
      stopReady();
      unlisten();
      window.removeEventListener('keydown', keys);
      size.disconnect();
      spoken.setEnabled(false);
      cancelVoice();
      clearTimeout(flashing);
      clearTimeout(noticeTimer);
    };
  });

  const working = $derived.by(() => {
    if (shortcutNotice) return shortcutNotice;
    if (speechSetup && listening && !micPermission) return speechSetup;
    if (held) {
      if (transcribing || held.released) return 'Transcribing…';
      if (micPermission) return 'Allow microphone access';
      if (starting) return reconnecting ? 'Reconnecting microphone…' : 'Opening microphone…';
      if (remaining <= 30) return 'Release to finish';
      return held.kind === 'agent' && held.draw
        ? 'Marks include whole windows'
        : 'Uuli’s listening';
    }
    if (recording && !pressingMic) {
      if (transcribing) return 'Transcribing…';
      return openingMic ? micStatus : preview || 'Uuli’s listening';
    }
    if (busy === 'looking') return `Looking at ${regions.length || !app ? 'the screen' : app}…`;
    if (busy === 'thinking') return mode === 'draft' ? 'Writing it as you would…' : 'Thinking…';
    return busy === 'pasting' ? 'Putting it in…' : '';
  });
  const showActivity = $derived(!!working && !dragging);
  // Keep the bar under the same point through transcription and the reply.
  const shortcutWidth = $derived(
    held?.kind === 'agent' || (busy && voiceAsk) ? 'w-[27rem]' : held ? 'w-[18rem]' : ''
  );
  const border = devProfile ? 'border-dev-profile' : 'border-accent';
  // The shell measures the visible row. Keep its usual footprint during a drag or voice status.
  const notify = $derived(
    counts.decisions > 0 && !unfolded && !showActivity && !dragging && !flash && !waiting
  );
  const drawer = $derived(unfolded && notifications && !showActivity);
  async function openUuli() {
    if (!inShell()) {
      window.open('/', '_blank', 'noopener');
      return;
    }
    if (await shell<boolean>('pill_open')) fold();
    else openFailed = true;
  }

  function toggleNotifications() {
    choosingMic = false;
    typing = false;
    notifications = !notifications;
  }
</script>

{#snippet statusCount(icon: IconName, count: number, label: string, tone: string)}
  {#if count > 0}
    <span class="flex items-center gap-0.5 {tone}" title={label}>
      <span class="grid size-5 place-items-center rounded-full bg-current">
        <Icon name={icon} size={14} stroke={2.2} class="text-content-inverted" />
      </span>
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
      <span class="sr-only">{count} {label}</span>
    </span>
  {/if}
{/snippet}

<svelte:head>
  <title>Uuli</title>
  <!-- The window is see-through: only the pill itself is drawn. -->
  {@html '<style>html,body{background:transparent!important;overflow:hidden}</style>'}
</svelte:head>

<!-- Keep the mark above the status on every edge. Measure the whole stack,
     including the overlap, so the native window fits it as the status changes. -->
<main
  bind:this={root}
  class="absolute z-50 flex w-max flex-col items-center p-2 {edge === 'bottom'
    ? 'bottom-0'
    : 'top-0'} {edge === 'left'
    ? 'start-0'
    : edge === 'right'
      ? 'end-0'
      : 'start-1/2 -translate-x-1/2'}"
  data-edge={edge}
>
  {#if showActivity}
    <div
      {@attach fromAction(grow)}
      class={[
        `active-mark bg-ink-900 shadow-2 relative z-10 -mb-2 grid size-[68px] place-items-center rounded-full border-2 ${border}`,
        { compact: !starting && !listening }
      ]}
    >
      <MarkCircle size={64} label="Uuli" />
    </div>
  {/if}
  <div
    class="shadow-2 relative flex {notify ? 'border-2' : 'border'} {border} {unfolded ||
    showActivity ||
    flash ||
    waiting
      ? 'bg-surface-card overflow-hidden'
      : 'bg-ink-900'} {unfolded && !showActivity
      ? 'rounded-20 w-[33rem]'
      : 'rounded-full'} {edge === 'bottom' ? 'flex-col-reverse' : 'flex-col'}"
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -- the row is a handle: its button carries the role -->
    <div
      class="relative flex shrink-0 items-center gap-2 select-none {showActivity
        ? unfolded
          ? 'h-11 w-[19rem] ps-1.5 pe-3.5'
          : 'h-11 max-w-[30rem] px-3.5'
        : notify
          ? 'size-16 justify-center cursor-grab active:cursor-grabbing'
          : 'h-8 cursor-grab active:cursor-grabbing'} {unfolded || flash || waiting
        ? 'px-[3px]'
        : ''} {showActivity ? shortcutWidth : ''} {unfolded && !showActivity
        ? 'justify-center text-caption text-content-muted font-semibold tabular-nums'
        : ''}"
      onpointerdown={(e) => {
        if (!held && !busy && !recording) rowDown(e);
      }}
      onpointermove={rowMove}
      onpointerup={rowUp}
      onpointercancel={() => (press = null)}
      title={unfolded || showActivity ? undefined : 'Point here to ask Uuli. Drag to move.'}
    >
      {#if unfolded}
        <button
          type="button"
          class="pressable relative grid size-[26px] shrink-0 place-items-center rounded-full {listening &&
          hasSignal
            ? 'bg-action-primary text-action-primary-label'
            : 'bg-surface-inset text-content-primary hover:bg-surface-card-hover'}"
          aria-pressed={listening}
          disabled={transcribing || !!asking || !!onceAnswer}
          aria-label={starting
            ? 'Cancel microphone startup'
            : openingMic
              ? 'Stop recording'
              : listening
                ? 'Stop listening'
                : 'Speak'}
          title={openingMic
            ? micStatus
            : listening
              ? 'Click when you are done'
              : 'Click and speak after the higher note. Uuli hears you on this Mac.'}
          onpointerdown={micDown}
          onpointerup={micUp}
          onpointercancel={() => {
            pressingMic = false;
            if (startedOnPress) cancelVoice();
          }}
          onclick={(e) => {
            if (e.detail === 0 || !startedOnPress) void toggleVoice();
            startedOnPress = false;
          }}
        >
          {#if openingMic}
            <span
              class="border-accent absolute inset-0 animate-pulse rounded-full border-2"
              aria-hidden="true"
            ></span>
          {:else if listening}
            <span
              class="border-accent-line absolute inset-0 rounded-full border-2"
              style:scale={1 + level * 0.45}
              style:opacity={0.4 + level * 0.6}
              aria-hidden="true"
            ></span>
          {/if}
          <Icon name={openingMic ? 'clock' : 'mic'} size={15} />
        </button>
        {#if !showActivity}
          {#if inShell() && !recording}
            <button
              type="button"
              class="pressable text-content-secondary hover:bg-surface-card-hover absolute start-[calc(50%+1rem)] grid size-6 place-items-center rounded-full"
              title="Choose microphone"
              aria-label="Choose microphone"
              aria-expanded={choosingMic}
              onclick={() => {
                setOpen(true);
                notifications = false;
                choosingMic = !choosingMic;
              }}
            >
              <Icon name="chevron-down" size={16} class={choosingMic ? 'rotate-180' : ''} />
            </button>
          {/if}
          <div
            class="absolute start-2 end-2 flex items-center justify-between pointer-events-none"
            role="group"
            aria-label="Chat activity"
          >
            <div class="pointer-events-auto flex items-center gap-1.5">
              {#if drawer}
                <button
                  type="button"
                  onclick={toggleNotifications}
                  class="pressable text-accent-label hover:bg-accent-surface grid size-7 place-items-center rounded-full"
                  aria-label="Back to chat"
                  title="Back to chat"
                >
                  <Icon name="chevron-right" class="rotate-180" size={19} />
                </button>
              {:else if canClear && !choosingMic && !recording && !picking}
                <button
                  type="button"
                  onclick={startFresh}
                  class="pressable text-content-secondary hover:bg-surface-card-hover grid size-7 place-items-center rounded-full"
                  aria-label="Clear the pill and start a new request"
                  title="Clear the pill and start a new request"
                >
                  <Icon name="x" size={16} />
                </button>
              {/if}
              {@render statusCount('clock', counts.running, 'Running', 'text-accent-label')}
              {@render statusCount(
                'key',
                counts.waiting,
                'Waiting for you',
                'text-status-caution-label'
              )}
              {@render statusCount('alert', counts.blocked, 'Blocked', 'text-status-caution-label')}
              {@render statusCount(
                'check',
                counts.finished,
                'Unread finished chats, including stopped runs',
                'text-status-success-label'
              )}
            </div>
            <div class="pointer-events-auto flex items-center gap-1">
              <button
                type="button"
                class="pressable text-accent-label hover:bg-accent-surface flex h-7 items-center gap-1 rounded-8 px-2"
                onclick={openUuli}
              >
                Open Uuli <Icon name="external" size={14} />
              </button>
              <button
                type="button"
                aria-label={'Notifications, ' + counts.decisions + ' waiting'}
                title="Notifications"
                aria-pressed={drawer}
                onclick={toggleNotifications}
                class="pressable text-accent-label aria-pressed:bg-accent-surface hover:bg-accent-surface flex h-7 items-center gap-1 rounded-8 px-1.5"
              >
                <Icon name="bell" size={17} />
                {#if counts.decisions > 0}
                  <span>{counts.decisions > 99 ? '99+' : counts.decisions}</span>
                {/if}
              </button>
            </div>
          </div>
        {/if}
      {/if}
      {#if showActivity}
        <span
          role="status"
          class="text-body text-content-primary flex min-w-0 flex-1 items-center gap-2 font-medium {shortcutWidth
            ? 'justify-center'
            : ''}"
        >
          {#if !unfolded}
            <span class="flex shrink-0 gap-0.5" aria-hidden="true">
              {#each [0, 1, 2] as d (d)}
                <span
                  class="think-dot bg-accent size-1.5 rounded-full"
                  style:animation-delay="{d * 160}ms"
                ></span>
              {/each}
            </span>
          {/if}
          {#if unfolded && listening && hasSignal && preview}
            <!-- Keep the newest words in view without moving the stop button. -->
            <span class="min-w-0 truncate text-start" dir="rtl"><bdi>{working}</bdi></span>
          {:else}
            <span class="truncate">{working}</span>
          {/if}
          {#if held && !held.released}
            <span
              class={[
                'text-caption ms-auto shrink-0 tabular-nums',
                { 'text-status-caution-label': remaining <= 30 }
              ]}
              title="Recording time remaining"
            >
              {timeLeft(remaining)} left
            </span>
          {:else if unfolded && !preview}
            <span class="text-caption text-content-muted ms-auto shrink-0">Ask Uuli</span>
          {/if}
        </span>
      {:else if !unfolded}
        {#if notify}
          <UuliDraw loop width={48} />
        {:else}
          <MarkCircle size={flash || waiting ? 26 : 32} label="Uuli" />
        {/if}
        {#if counts.decisions && !dragging}
          <span
            class="bg-accent-label text-action-primary-label pointer-events-none grid place-items-center rounded-full px-1 font-bold tabular-nums {notify
              ? 'text-small absolute -inset-bs-1 -end-1 h-[22px] min-w-[22px]'
              : 'text-caption h-[18px] min-w-[18px]'}"
            role="status"
            aria-label={counts.decisions === 1
              ? '1 decision waiting'
              : counts.decisions + ' decisions waiting'}
          >
            {counts.decisions > 99 ? '99+' : counts.decisions}
          </span>
        {/if}
        <span
          class="text-body max-w-[29rem] min-w-0 truncate font-medium {!dragging &&
          (flash || waiting)
            ? ''
            : 'hidden'}"
          role="status"
        >
          {#if flash}
            {#key flash}
              <span class="settle-in text-content-primary flex items-center gap-1.5 pe-2.5">
                {#if verifiedFlash}
                  <Icon name="check" size={14} stroke={2.4} class="text-status-success-label" />
                {:else}
                  <Icon name="mic" size={14} />
                {/if}
                <span class="truncate">{flash}</span>
              </span>
            {/key}
          {:else if waiting}
            <span class="text-content-primary flex items-center gap-2 pe-2.5">
              <span class="bg-accent size-2 rounded-full" aria-hidden="true"></span>
              {note && !result
                ? 'Uuli needs you'
                : mode === 'draft'
                  ? 'Draft ready'
                  : 'Answer ready'}
            </span>
          {/if}
        </span>
      {/if}
    </div>

    {#if openFailed}
      <p class="text-caption text-content-secondary px-3 py-1" role="alert">
        Couldn’t open Uuli. Try again from the Dock.
      </p>
    {/if}
    {#if drawer}
      <Notifications {rows} close={fold} />
    {:else if unfolded && choosingMic}
      <div class="border-border-subtle {edge === 'bottom' ? 'border-b' : 'border-t'}">
        <Microphone
          onpick={(name) => {
            choosingMic = false;
            micChoice = name;
            if (note === micError) note = '';
          }}
        />
      </div>
    {:else if unfolded && !showActivity && !drawer}
      <div
        class="border-border-subtle flex flex-col gap-2 px-2.5 pb-2.5 {edge === 'bottom'
          ? 'border-b pt-2.5'
          : 'border-t pt-2.5'}"
      >
        {#if micChoice}
          <p class="text-small text-content-secondary flex items-center gap-1.5" role="status">
            <Icon name="check" size={14} class="text-status-success-label" />
            <span class="truncate">Microphone set to {micChoice}</span>
          </p>
        {/if}
        {#if transcript}
          <textarea
            {...messageSpelling()}
            class="field text-body resize-none px-3 py-2"
            rows="3"
            aria-label="Voice transcript"
            bind:value={transcript}></textarea>
          <div class="flex gap-2">
            <Button size="sm" onclick={copy}>Copy transcript</Button>
            <Button size="sm" variant="quiet" onclick={() => (transcript = '')}>Dismiss</Button>
          </div>
        {:else if form}
          <p class="text-small text-content-secondary">{result}</p>
          <div class="max-h-64 overflow-y-auto">
            {#each form.labels as label, i}
              {const choices = $derived(form.options?.[i] ?? [])}
              <div class="mb-3">
                <label class="text-small block">
                  {label}
                  <input
                    class="field text-body mt-1 block w-full px-2 py-1"
                    bind:value={form.values[i]}
                    onpointerdown={() => void shell('pill_keys')}
                  />
                </label>
                {#if choices.length === 1 && form.values[i] === choices[0].value}
                  <span class="text-small text-content-secondary">{choices[0].source}</span>
                {:else if choices.length}
                  <div class="mt-1 flex flex-wrap gap-1">
                    {#each choices as choice}
                      <button
                        type="button"
                        class="pressable text-small border-border-control aria-pressed:border-accent-line max-w-full rounded-lg border px-2 py-1 text-start break-all"
                        aria-pressed={form.values[i] === choice.value}
                        onclick={() => {
                          if (form) form.values[i] = choice.value;
                        }}
                      >
                        {choice.value}
                        <span class="text-content-secondary">{choice.source}</span>
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
          <div class="flex gap-2">
            <Button size="sm" disabled={!form.values.some(Boolean)} onclick={fill}>
              Fill in {seen.app ?? 'the app'}
            </Button>
            <Button size="sm" variant="quiet" onclick={close}>Cancel</Button>
          </div>
        {:else if result || (mode === 'compose' && asked)}
          <div class="speak-in flex flex-col gap-2">
            {#if mode === 'draft' || mode === 'compose'}
              {#if attachment}
                <img
                  class="max-h-44 w-full rounded-lg object-contain"
                  alt="Selected part of the screen"
                  src={'data:image/png;base64,' + attachment}
                />
                <div class="flex items-center justify-between gap-1">
                  <Button
                    size="sm"
                    variant="quiet"
                    onclick={() => (ink ? hideInk() : void showInk())}
                  >
                    {ink ? 'Hide outline' : 'Show outline'}
                  </Button>
                  <Button size="sm" variant="quiet" onclick={copyPicture}>Copy picture</Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    onclick={() => {
                      hideInk();
                      shapes = [];
                      attachment = '';
                    }}
                  >
                    Remove
                  </Button>
                </div>
              {/if}
              <textarea
                {...messageSpelling()}
                onpointerdown={() => void shell('pill_keys')}
                bind:value={result}
                aria-label="The draft"
                placeholder={attachment ? 'Add a caption (optional)' : undefined}
                rows={attachment ? 2 : 5}
                class="field text-body max-h-64 resize-none px-3 py-2"></textarea>
              {#if mode === 'compose'}
                {#if conversations.length && destination === 'messages'}
                  <p class="text-small text-content-secondary">
                    {conversations.length > 1
                      ? 'Which Messages conversation?'
                      : conversations[0].confirm
                        ? 'Did you mean this conversation?'
                        : 'Open this draft in Messages.'} You press Send.
                  </p>
                  {#each conversations as conversation}
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!result.trim() && !attachment}
                      onclick={() => void openDraft('messages', false, conversation)}
                    >
                      {conversation.label}
                    </Button>
                  {/each}
                  {#if attachment && result.trim()}
                    <Button size="sm" variant="quiet" onclick={copy}>Copy caption</Button>
                  {/if}
                  <Button
                    size="sm"
                    variant="quiet"
                    onclick={() => {
                      conversations = [];
                      recipients = [];
                    }}
                  >
                    Choose another destination
                  </Button>
                {:else if choosingChat && destination}
                  <p class="text-small text-content-secondary">
                    Choose the {destination === 'slack' ? 'channel or DM' : 'group or chat'} in {labels[
                      destination
                    ]} and click the empty message box. You press Send.
                  </p>
                  <div class="flex gap-1.5">
                    <Button
                      size="sm"
                      disabled={!result.trim() || !canPlace(destination, front)}
                      onclick={() => destination && void openDraft(destination, true)}
                    >
                      Place draft
                    </Button>
                    <Button size="sm" variant="secondary" onclick={() => (choosingChat = false)}>
                      Change app
                    </Button>
                    <Button size="sm" variant="quiet" onclick={copy}>Copy</Button>
                  </div>
                {:else}
                  <p class="text-small text-content-secondary">
                    Open a draft. Choose who gets it and press Send there.
                  </p>
                  <div class="flex flex-wrap gap-1.5">
                    {#each destinations.filter((target) => !attachment || !chatApps[target]) as target}
                      <Button
                        size="sm"
                        variant={target === destination ? 'primary' : 'secondary'}
                        disabled={!result.trim() && !attachment}
                        onclick={() => void openDraft(target)}
                      >
                        {labels[target]}
                      </Button>
                    {/each}
                    {#if result.trim()}<Button size="sm" variant="quiet" onclick={copy}>
                        {attachment ? 'Copy caption' : 'Copy'}
                      </Button>{/if}
                  </div>
                {/if}
              {:else}
                <div class="flex flex-wrap gap-1.5">
                  {#if !markedAnswer}
                    <Button
                      size="sm"
                      class="flex-1"
                      disabled={!seen.bundle}
                      title="Pastes the draft into the text box. Uuli never sends it."
                      onclick={insert}
                    >
                      Put it in {seen.app ?? 'the app'}
                    </Button>
                  {/if}
                  <Button
                    size="sm"
                    variant="secondary"
                    title="Writes it again. Type on the line first to say what to change."
                    onclick={() => go('draft')}
                  >
                    Draft again
                  </Button>
                  <Button size="sm" variant="secondary" onclick={copy}>
                    <Icon name="copy" size={14} /> Copy
                  </Button>
                  <Button size="sm" variant="quiet" onclick={() => (mode = 'compose')}>
                    Open in…
                  </Button>
                </div>
              {/if}
            {:else}
              <div
                class="copyable markdown text-reading text-content-primary max-h-72 overflow-auto wrap-anywhere"
              >
                {@html renderMarkdown(result)}
              </div>
              {#if presenting && steps.length > 1}
                <p role="status" class="text-caption text-content-secondary">
                  Step {stepIndex + 1} of {steps.length}
                  {#if captioned && steps[stepIndex]?.speech}
                    · {steps[stepIndex].speech}{/if}
                </p>
              {/if}
              <div class="flex flex-wrap gap-2">
                {#if !compactReply}
                  <Button
                    size="sm"
                    variant="secondary"
                    onclick={() => {
                      stopReply();
                      hideInk();
                      mode = 'compose';
                    }}
                  >
                    Open in…
                  </Button>
                {/if}
                {#if shapes.length}
                  <Button size="sm" onclick={() => (ink ? hideInk() : void showInk())}>
                    {ink ? 'Hide marks' : 'Show marks'}{#if !compactReply}
                      ({shapes.length}){/if}
                  </Button>
                {/if}
                {#if chat || exchange}<Button
                    size="sm"
                    variant="secondary"
                    disabled={savingChat}
                    onclick={openChat}
                  >
                    {savingChat ? 'Starting chat…' : 'Continue in chat'}
                  </Button>{/if}
                {#if compactReply}
                  {#if following}
                    <Button size="sm" variant="secondary" onclick={focusLine}>
                      Ask a follow-up
                    </Button>
                  {/if}
                  {#if spoken.busy || presenting}
                    <Button size="sm" variant="secondary" title="Stop speaking" onclick={stopReply}>
                      Stop
                    </Button>
                  {:else if (script && spoken.enabled) || (steps.length && shapes.length)}
                    <Button size="sm" variant="secondary" onclick={replay}>Replay</Button>
                  {/if}
                  <Button size="sm" variant="quiet" onclick={() => (compactReply = false)}>
                    More
                  </Button>
                {:else}
                  <Button size="sm" variant="secondary" onclick={copy}>
                    <Icon name="copy" size={14} /> Copy
                  </Button>
                {/if}
              </div>
            {/if}
            {#if sawLine && !compactReply}
              <p class="text-caption text-content-muted flex items-center gap-1.5">
                <Icon name="eye" size={12} />
                {sawLine}
                {attachment ? 'Only the preview remains.' : 'The picture was discarded.'}
              </p>
            {/if}
          </div>
        {/if}

        {#if !compactReply}
          <form
            class="flex items-center gap-1.5"
            onsubmit={(e) => {
              e.preventDefault();
              if (text.trim()) void go('agent');
            }}
          >
            <input
              bind:this={input}
              value={line}
              readonly={recording}
              oninput={(e) => {
                voiced = false;
                text = e.currentTarget.value;
              }}
              onpointerdown={() => void shell('pill_keys')}
              onfocus={() => (typing = true)}
              onblur={() => (typing = false)}
              onkeydown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if (text.trim()) void go('agent');
                }
              }}
              placeholder={openingMic
                ? micStatus
                : transcribing
                  ? 'Transcribing…'
                  : listening
                    ? 'Listening…'
                    : following && (withWindow || regions.length)
                      ? 'Ask a follow-up about this window'
                      : result
                        ? 'Ask something else'
                        : 'What would you like Uuli to do?'}
              aria-label="What you want"
              class="field text-body h-9 min-w-0 flex-1 px-3"
            />
            <Button
              type="submit"
              size="sm"
              disabled={!text.trim() || recording || !!asking || !!onceAnswer}
            >
              Ask Uuli
            </Button>
          </form>

          <div class="flex flex-wrap items-center gap-2 px-0.5">
            <Toggle checked={spoken.enabled} label="Speak replies" onchange={chooseSpeech} />
            <span class="text-small text-content-primary">Speak replies</span>
            {#if spoken.busy || presenting}
              <Button size="sm" variant="secondary" onclick={stopReply}>Stop speaking</Button>
            {:else if ((script && spoken.enabled) || (steps.length && shapes.length)) && !held && !recording}
              <Button size="sm" variant="quiet" onclick={replay}>
                {steps.length || voiceAsk ? 'Replay' : 'Read aloud'}
              </Button>
            {:else}
              <span class="text-caption text-content-muted">Voice questions only</span>
            {/if}
          </div>
          {#if speechSaveError}<p role="status" class="text-small text-content-secondary">
              Uuli couldn’t save this choice. It will only last until you quit.
            </p>{/if}
        {/if}
        {#if spoken.error}<p class="text-small text-content-secondary" role="status">
            {spoken.error}
          </p>{/if}
        {#if (app || screenLabel) && !compactReply}
          <div class="flex min-w-0 items-center gap-3 px-0.5">
            <Toggle
              checked={withWindow && !regions.length}
              disabled={!!regions.length || !!asking || !!onceAnswer}
              label={screenLabel ? 'Include current screen' : 'Include current window'}
              onchange={(checked) => (withWindow = checked)}
            />
            <div class="min-w-0 flex-1" title={windowTitle || app}>
              <div class="text-small text-content-primary font-medium">
                {screenLabel ? 'Current screen' : 'Current window'}
              </div>
              <div class="text-caption text-content-secondary truncate">
                {regions.length
                  ? 'Using marked windows only'
                  : screenLabel
                    ? 'Ask shares this display with your AI'
                    : windowTitle || app}
              </div>
            </div>
            {#if regions.length < MOST_REGIONS && !asking && !onceAnswer && !recording}
              <Chip
                title="Include the full windows you point to or draw on"
                onclick={() => void pick()}
              >
                <Icon name="plus" size={13} /> Mark
              </Chip>
            {/if}
          </div>
        {/if}

        {#if regions.length}
          <ul class="flex flex-wrap gap-1.5">
            {#each regions as r, i (r.id)}
              <li
                class="bg-surface-inset text-small text-content-secondary flex h-7 items-center gap-1.5 rounded-full ps-3 pe-1"
              >
                <Icon name="image" size={13} />
                Window {i + 1}
                <span class="text-content-muted">
                  {Math.round(r.size.width)} × {Math.round(r.size.height)}
                </span>
                <button
                  type="button"
                  class="pressable hover:text-content-primary grid size-5 place-items-center rounded-full"
                  aria-label="Remove window {i + 1}"
                  onclick={() => dropRegion(r.id)}
                >
                  <Icon name="x" size={11} />
                </button>
              </li>
            {/each}
          </ul>
        {/if}

        {#if asking || onceAnswer}
          <div class="bg-surface-inset rounded-12 flex flex-col gap-2 px-3 py-2.5" role="group">
            <p class="text-body text-content-primary font-medium">
              Let Uuli see the window when you ask?
            </p>
            <p class="text-small text-content-secondary">
              Uuli uses the front window or, when none is focused, the current screen. Drawing
              includes each full window you touch, even parts behind another window. Hide private
              details first. Uuli sends each picture to your AI once, then discards it. Screen
              answers stay here until you continue in chat. Tasks that need tools use a chat.
            </p>
            <div class="flex gap-1.5">
              <Button size="sm" onclick={() => (onceAnswer ? onceAnswer(true) : void decide(true))}>
                Let Uuli look
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onclick={() => (onceAnswer ? onceAnswer(false) : void decide(false))}
              >
                Not now
              </Button>
            </div>
          </div>
        {/if}

        <div aria-live="polite">
          {#if note}
            {#key note}
              <p
                class="text-small settle-in flex items-start gap-1.5 {noteGood || suggestion
                  ? 'text-content-secondary'
                  : 'text-status-danger-label'}"
              >
                {#if noteGood}
                  <Icon
                    name="check"
                    size={14}
                    stroke={2.4}
                    class="text-status-success-label mt-0.5"
                  />
                {/if}
                {note}
              </p>
              {#if suggestion}
                {const prompt = $derived(suggestion)}
                {const best = $derived(prompt.candidates[0])}
                {#if choosingApp}
                  <input
                    class="field text-body mt-2 w-full px-3 py-2"
                    type="search"
                    aria-label="Find an app"
                    placeholder="Find an app"
                    onpointerdown={() => void shell('pill_keys')}
                    bind:value={appFilter}
                  />
                  <p class="text-small text-content-muted mt-2">
                    Choose an app to open and remember.
                  </p>
                  <div class="max-h-44 overflow-y-auto mt-1">
                    {#each prompt.apps
                      .map((app, index) => ({ ...app, index }))
                      .filter((app) => app.name
                          .toLowerCase()
                          .includes(appFilter.trim().toLowerCase())) as app (app.bundle)}
                      <button
                        class="block w-full text-start rounded-lg px-2 py-1.5 hover:bg-black/10 focus-visible:-outline-offset-2"
                        onclick={() => acceptSuggestion(app.index)}
                      >
                        <span class="block text-body font-medium truncate">{app.name}</span>
                        {#if prompt.apps.some((other) => other.bundle !== app.bundle && other.name.toLowerCase() === app.name.toLowerCase())}
                          <span class="block text-small text-content-muted truncate">
                            {app.bundle}
                          </span>
                        {/if}
                      </button>
                    {:else}
                      <p class="text-small text-content-muted px-2 py-2">No matching apps</p>
                    {/each}
                  </div>
                {:else if prompt.saved !== null}
                  {const saved = $derived(prompt.saved)}
                  <div class="mt-2 flex flex-wrap gap-2 max-h-44 overflow-y-auto">
                    <Button size="sm" onclick={() => acceptSuggestion(saved)}>
                      Keep {prompt.apps[saved].name}
                    </Button>
                    {#each prompt.candidates as index}
                      <Button size="sm" variant="secondary" onclick={() => acceptSuggestion(index)}>
                        Use {prompt.apps[index].name}
                      </Button>
                    {/each}
                  </div>
                {:else}
                  <div class="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" onclick={() => acceptSuggestion(best)}>
                      Open &amp; remember
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onclick={() => acceptSuggestion(best, false)}
                    >
                      Open once
                    </Button>
                  </div>
                {/if}
                <div class="mt-1 flex gap-2">
                  {#if !choosingApp}
                    <Button
                      size="sm"
                      variant="quiet"
                      onclick={() => {
                        choosingApp = true;
                        note = 'Which app did you mean by “' + prompt.heard + '”?';
                      }}
                    >
                      Choose another app
                    </Button>
                  {/if}
                  <Button size="sm" variant="quiet" onclick={close}>Cancel</Button>
                </div>
              {:else if pastePermission === 'automation'}
                <Button size="sm" class="mt-2" onclick={() => openSettings('automation')}>
                  Open Automation
                </Button>
              {:else if pastePermission === 'accessibility'}
                <div class="mt-2 flex flex-wrap gap-1.5">
                  <Button size="sm" onclick={() => openSettings('accessibility')}>
                    Open Accessibility
                  </Button>
                  <Button size="sm" variant="secondary" onclick={() => openSettings('show-app')}>
                    Show in Finder
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={checkingAccess}
                    onclick={checkAccess}
                  >
                    {checkingAccess ? 'Checking…' : 'Check access'}
                  </Button>
                </div>
              {:else if retryLook}
                {const retry = $derived(retryLook.action)}
                <div class="mt-2 flex flex-wrap gap-1.5">
                  {#if retryLook.permission}
                    <Button size="sm" onclick={() => openSettings('screen')}>
                      Open System Settings
                    </Button>
                  {/if}
                  {#if retry === 'region'}
                    <Button size="sm" variant="secondary" onclick={pick}>Draw again</Button>
                  {:else}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!app || (!!seen.bundle && front?.bundle !== seen.bundle)}
                      onclick={() => go(retry)}
                    >
                      Try again{seen.app ? ` in ${seen.app}` : ''}
                    </Button>
                  {/if}
                </div>
              {/if}
            {/key}
          {/if}
        </div>
      </div>
    {/if}
  </div>
</main>

<style>
  .active-mark {
    transition: transform var(--motion-slow) cubic-bezier(0.28, 0.1, 0.18, 1);
  }

  /* The bar stays put. Keep four points of overlap at the idle diameter. */
  .active-mark.compact {
    transform: translateY(13px) scale(0.5);
    transition-duration: var(--motion-base);
  }

  .active-mark:global([data-waiting]) {
    transition: none;
  }

  .active-mark:global([data-waiting]) + div {
    opacity: 0;
    animation: none;
  }

  .active-mark + div {
    animation: reveal-bar var(--motion-base) var(--ease-out-soft) var(--motion-fast) backwards;
  }

  @keyframes reveal-bar {
    from {
      opacity: 0;
    }
  }
</style>
