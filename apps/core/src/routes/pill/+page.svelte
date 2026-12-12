<script lang="ts">
  import { onMount, tick } from 'svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { Listener } from '#lib/voice/listen.ts';
  import { Asks, pasteThroughPill, putNote, whyNotPut } from './put.ts';
  import {
    inShell,
    isDrag,
    listen,
    shell,
    staysOpen,
    type Edge,
    type Front,
    type Region,
    type Seen
  } from './shell.ts';

  /**
   * The pill (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md): Uuli over
   * every app. Closed, it is the mark alone. Pointing at it opens the microphone where the mark
   * was and a line to type; an ask takes one picture of that app's window, or of the regions the
   * user marked. While Uuli works the pill is one line that says what it is doing, and the keys
   * are back with the app. An answer unfolds under it; a draft goes into the app's text box only
   * on the click on "Put it in", and the pill then closes with a line that says so. A press
   * anywhere else folds it, with the answer still there to point at for a couple of minutes.
   */
  type Mode = 'draft' | 'explain' | 'ask';
  interface Look {
    id: string;
    kind: 'window' | 'region';
    size: { width: number; height: number };
    lines: number;
  }

  const DID_NOT_WORK = 'That did not work. Try again.';
  const MOST_REGIONS = 3;
  /** How long the row says what was just done, and how long a folded answer is kept. */
  const FLASH_MS = 2600;
  const KEPT_MS = 120_000;

  let front = $state<Front | null>(null);
  let edge = $state<Edge>('top');
  let over = $state(false);
  let open = $state(false);
  let typing = $state(false);
  let text = $state('');
  let busy = $state<null | 'looking' | 'thinking' | 'pasting'>(null);
  let mode = $state<Mode | null>(null);
  let result = $state('');
  let note = $state('');
  let noteGood = $state(true);
  /** The window picture goes with an ask unless the user turns it off or marked regions. */
  let withWindow = $state(true);
  let regions = $state<Look[]>([]);
  /** What the last answer looked at, to say so under it. */
  let sawLine = $state('');
  /** The first time a picture would help: the ask waits on the user's yes or no. */
  let asking = $state<Mode | null>(null);
  let listening = $state(false);
  let level = $state(0);
  /** The app the answer is about: "Put it in" goes there, and only while it is still in front. */
  let seen = $state<Seen>({});
  /** What they last asked, for "Draft again". */
  let asked = $state('');
  /** What was just done, said in the row for a moment: "In Notes", "Copied". */
  let flash = $state('');
  /** The answer is dealt with (put in, copied, or left by a press elsewhere): it no longer holds the pill open. */
  let settled = $state(false);
  /** They went back to their work while Uuli was working: the answer waits behind the row. */
  let left = false;
  let waiting = $state(false);
  /** A region is being marked on the stage, where every press is somewhere else. */
  let picking = false;
  let starting = false;

  let root: HTMLElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let closing: ReturnType<typeof setTimeout> | undefined;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let flashing: ReturnType<typeof setTimeout> | undefined;
  const listener = new Listener();
  /** Which ask is the current one: an answer to a cleared ask is dropped. */
  const asks = new Asks();

  const app = $derived(front && !front.own ? front.app : '');
  const pinned = $derived(
    staysOpen({
      typing,
      text,
      busy: busy !== null,
      listening,
      result: result !== '',
      note: note !== '',
      looks: regions.length,
      asking: asking !== null,
      settled
    })
  );
  /** The line, the buttons and the answer show; while Uuli works the pill is its row alone. */
  const unfolded = $derived(open && busy === null);

  function setOpen(next: boolean) {
    clearTimeout(closing);
    clearTimeout(opening);
    open = next;
  }

  /** The pointer came or went: open after a beat, so passing over the pill opens nothing. */
  function hover(isOver: boolean) {
    over = isOver;
    clearTimeout(closing);
    clearTimeout(opening);
    if (isOver) opening = setTimeout(() => (open = true), 140);
    else if (!pinned) closing = setTimeout(() => (open = false), 320);
  }

  // Nothing of the user's is left in it and the pointer is away: it closes.
  $effect(() => {
    if (!pinned && !over && open && inShell()) {
      clearTimeout(closing);
      closing = setTimeout(() => (open = false), 320);
    }
  });

  // A folded answer is kept for a while, then let go.
  $effect(() => {
    if (open || busy || !(result || note || text)) return;
    const t = setTimeout(reset, KEPT_MS);
    return () => clearTimeout(t);
  });

  // Pointing at a waiting answer is seeing it.
  $effect(() => {
    if (unfolded) waiting = false;
  });

  /** Folds to the row. What is in the pill stays, to point at again. */
  function fold() {
    typing = false;
    input?.blur();
    // In a browser the page stays open, to be looked at.
    if (inShell()) setOpen(false);
  }

  /** The work is done: the row says so for a moment, and the pill closes. */
  function done(said: string) {
    settled = true;
    flash = said;
    clearTimeout(flashing);
    flashing = setTimeout(() => (flash = ''), FLASH_MS);
    fold();
  }

  /** A press somewhere else, or another app came forward: they are back at their work. */
  function away() {
    if (picking || listening || starting || busy === 'pasting' || !inShell()) return;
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
    setOpen(true);
    await shell('pill_keys');
    await tick();
    input?.focus();
  }

  function reset() {
    asks.clear();
    if (regions.length) void forget(regions.map((r) => r.id));
    text = '';
    result = '';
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

  /** Escape, or the close button: everything cleared, the keys back with the app in front. */
  function close() {
    if (listening) void stopListening(false);
    reset();
    flash = '';
    typing = false;
    input?.blur();
    setOpen(false);
    void shell('pill_release');
  }

  async function post<T>(body: Record<string, unknown>): Promise<T | null> {
    try {
      const r = await fetch('/api/pill', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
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

  type LookAnswer = { look?: Look; need?: 'switch'; error?: string };

  /** One ask: note the app, take the window's picture unless regions were marked, then ask. */
  async function go(m: Mode, decided = false) {
    if (busy) return;
    // "Draft again" with an empty line writes from what they asked the first time.
    const instruction = text.trim() || (result && m === mode ? asked : '');
    mode = m;
    note = '';
    result = '';
    sawLine = '';
    flash = '';
    settled = false;
    waiting = false;
    left = false;
    busy = 'looking';
    const current = asks.start();
    const noted = (await shell<Seen>('pill_seen')) ?? {};
    if (!current()) return;
    seen = noted;
    // The keys go back to their app: they can keep working while Uuli does.
    typing = false;
    void shell('pill_release');
    let looks = regions.map((r) => r.id);
    let saw = regions.length
      ? regions.length === 1
        ? 'the region you marked'
        : `the ${regions.length} regions you marked`
      : '';
    if (!looks.length && withWindow && seen.pid) {
      const got = await post<LookAnswer>({ action: 'look', context: seen });
      // Cleared meanwhile: the look is taken back and nothing is asked.
      if (!current()) return void (got?.look && forget([got.look.id]));
      if (got?.need === 'switch') {
        // "Not now" asks without a picture, this once.
        if (!decided) {
          busy = null;
          asking = m;
          show();
          return;
        }
      } else if (got?.look) {
        looks = [got.look.id];
        saw = `the ${seen.app ?? 'app'} window`;
      } else return fail(got?.error);
    }
    busy = 'thinking';
    // Each look is used once: the core removes it with the answer.
    regions = [];
    const answer = await post<{ text?: string; error?: string; note?: string }>({
      action: m,
      context: seen,
      instruction: instruction || undefined,
      looks
    });
    // Cleared meanwhile: the answer is dropped, never shown and never put anywhere.
    if (!current()) return;
    if (!answer || answer.error) return fail(answer?.error);
    busy = null;
    result = answer.text ?? '';
    asked = instruction;
    text = '';
    sawLine = saw ? `Uuli looked at ${saw}.` : '';
    if (answer.note) {
      note = answer.note;
      noteGood = false;
    }
    show();
  }

  /** The user's answer to "may Uuli look": yes turns the switch on, then the ask goes on. */
  async function decide(yes: boolean) {
    const m = asking;
    asking = null;
    if (!m) return;
    if (yes) await post({ on: true });
    else withWindow = false;
    await go(m, true);
  }

  /** The shell's answer to a marked region: its picture is taken now, with the pill out of it. */
  async function marked(region: Region | null) {
    picking = false;
    await focusLine();
    if (!region) return;
    busy = 'looking';
    note = '';
    const current = asks.start();
    await shell('pill_cloak', { on: true });
    // A frame for the pill to leave the screen before the picture.
    await new Promise((r) => setTimeout(r, 60));
    const got = await post<LookAnswer>({
      action: 'look',
      context: { app: front?.app, bundle: front?.bundle },
      rect: { x: region.x, y: region.y, width: region.width, height: region.height }
    });
    await shell('pill_cloak', { on: false });
    // Cleared meanwhile: the look is taken back.
    if (!current()) return void (got?.look && forget([got.look.id]));
    busy = null;
    if (got?.need === 'switch') {
      const yes = await askOnce();
      if (yes) return marked(region);
      return;
    }
    if (!got?.look) return fail(got?.error);
    regions = [...regions, got.look];
  }

  /** Marking a region is itself the ask to look, so the switch is offered right there. */
  let onceAnswer: ((yes: boolean) => void) | null = $state(null);
  function askOnce(): Promise<boolean> {
    return new Promise((done) => {
      onceAnswer = async (yes) => {
        onceAnswer = null;
        if (yes) await post({ on: true });
        done(yes);
      };
    });
  }

  async function pick() {
    if (busy || regions.length >= MOST_REGIONS) return;
    picking = inShell();
    if ((await shell('pill_pick')) === null && !inShell()) {
      noteGood = false;
      note = 'Marking a region works in the Uuli app.';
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
    if (!result) return;
    const why = whyNotPut(front, seen);
    if (why || !seen.bundle) {
      noteGood = false;
      note = why ?? '';
      return;
    }
    busy = 'pasting';
    // The keys go back to the app first, or the paste would land in the pill.
    await shell('pill_release');
    await new Promise((r) => setTimeout(r, 120));
    // The core checks the app in front again before it presses a key.
    const answer = await pasteThroughPill({ bundle: seen.bundle, text: result });
    busy = null;
    ({ ok: noteGood, note } = putNote(answer, seen.app ?? 'the app'));
    if (noteGood) done(`In ${seen.app ?? 'the app'}, not sent`);
    else {
      left = false;
      setOpen(true);
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(result).catch(() => {});
    noteGood = true;
    note = 'Copied.';
    void shell('pill_release');
    done('Copied');
  }

  let meter: ReturnType<typeof setInterval> | undefined;

  async function startListening() {
    note = '';
    starting = true;
    try {
      await listener.start();
    } catch {
      starting = false;
      noteGood = false;
      note =
        'Uuli could not use the microphone. Allow it in System Settings, Privacy & Security, Microphone.';
      return;
    }
    starting = false;
    listening = true;
    meter = setInterval(() => (level = listener.level()), 60);
  }

  /** Stops, and puts what Whisper heard on the line for the user to read before they ask. */
  async function stopListening(keep = true) {
    clearInterval(meter);
    listening = false;
    level = 0;
    try {
      const heard = await listener.stop();
      if (keep && heard.trim()) text = [text.trim(), heard.trim()].filter(Boolean).join(' ');
    } catch {
      if (keep) {
        noteGood = false;
        note = 'Uuli could not hear that. Try again.';
      }
    }
    if (keep) await focusLine();
  }

  // A press on the pill's own row: a click opens the line, a drag moves the pill.
  let press: { x: number; y: number } | null = null;
  function rowDown(e: PointerEvent) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input')) return;
    press = { x: e.screenX, y: e.screenY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function rowMove(e: PointerEvent) {
    if (!press || !isDrag(press, { x: e.screenX, y: e.screenY })) return;
    press = null;
    // Dragged closed, so the spots on the stage are the size of what lands on them.
    if (!pinned) setOpen(false);
    void shell('pill_drag');
  }
  function rowUp() {
    if (!press) return;
    press = null;
    // A click on the bare mark, before the pill has opened, is the click on the microphone
    // that takes its place. With something already in the pill, it opens to that.
    if (!open && !busy && !result && !note && !text && !asking) {
      setOpen(true);
      void startListening();
    } else void focusLine();
  }

  onMount(() => {
    const unlisten = listen({
      front: (f) => {
        // Another app came forward: what is open here was about the one before.
        if (front && f && f.bundle !== front.bundle) away();
        front = f;
      },
      hover,
      anchor: (e) => (edge = e),
      region: (r) => void marked(r),
      open: () => void focusLine(),
      away
    });
    void shell<{ edge: Edge; front: Front | null } | null>('pill_ready').then((s) => {
      if (!s) return;
      edge = s.edge;
      front = s.front;
    });
    // In a browser there is no pointer watcher: the page stays open to be looked at.
    if (!inShell()) open = true;

    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', keys);

    // The window is the size of what is drawn, so the pill covers nothing it does not show.
    const size = new ResizeObserver(() => {
      if (!root) return;
      const r = root.getBoundingClientRect();
      void shell('pill_size', { width: Math.ceil(r.width), height: Math.ceil(r.height) });
    });
    if (root) size.observe(root);
    return () => {
      unlisten();
      window.removeEventListener('keydown', keys);
      size.disconnect();
      clearInterval(meter);
      clearTimeout(flashing);
    };
  });

  const working = $derived(
    busy === 'looking'
      ? `Looking at ${regions.length || !app ? 'the screen' : app}…`
      : busy === 'thinking'
        ? mode === 'draft'
          ? 'Writing it as you would…'
          : 'Thinking…'
        : busy === 'pasting'
          ? 'Putting it in…'
          : ''
  );
</script>

<svelte:head>
  <title>Uuli</title>
  <!-- The window is see-through: only the pill itself is drawn. -->
  {@html '<style>html,body{background:transparent!important;overflow:hidden}</style>'}
</svelte:head>

<!--
  One rounded shape. Closed: the mark, and beside it what Uuli is doing or just did. Open: the
  microphone, the answer if there is one, the line, and what to do with it. On the bottom edge it grows up, so
  its own row stays where it sits.
-->
<main
  bind:this={root}
  class="absolute z-50 w-max p-2 {edge === 'bottom' ? 'start-0 bottom-0' : 'start-0 top-0'}"
  data-edge={edge}
>
  <div
    class="bg-surface-card border-border-control shadow-2 flex overflow-hidden border {unfolded
      ? 'rounded-20 w-[27rem]'
      : 'rounded-full'} {edge === 'bottom' ? 'flex-col-reverse' : 'flex-col'}"
  >
    <!--
      The row. Closed, it is the mark alone, with a line beside it only while there is something
      to say. Open, the microphone takes the mark's place, so pointing and one click is talking.
    -->
    <!-- svelte-ignore a11y_no_static_element_interactions -- the row is a handle: its button carries the role -->
    <div
      class="flex h-8 shrink-0 cursor-default items-center gap-2 px-[3px] select-none {unfolded
        ? edge === 'left'
          ? 'justify-start'
          : edge === 'right'
            ? 'justify-end'
            : 'justify-center'
        : ''}"
      onpointerdown={rowDown}
      onpointermove={rowMove}
      onpointerup={rowUp}
      onpointercancel={() => (press = null)}
      title={unfolded ? undefined : 'Point here to ask Uuli. Drag to move.'}
    >
      {#if unfolded}
        <button
          type="button"
          class="pressable relative grid size-[26px] shrink-0 place-items-center rounded-full {listening
            ? 'bg-action-primary text-action-primary-label'
            : 'bg-surface-inset text-content-primary hover:bg-surface-card-hover'}"
          aria-pressed={listening}
          aria-label={listening ? 'Stop listening' : 'Speak'}
          title={listening
            ? 'Click when you are done'
            : 'Click and speak. Uuli hears you on this Mac.'}
          onclick={() => (listening ? stopListening() : startListening())}
        >
          {#if listening}
            <span
              class="border-accent-line absolute inset-0 rounded-full border-2"
              style:scale={1 + level * 0.45}
              style:opacity={0.4 + level * 0.6}
              aria-hidden="true"
            ></span>
          {/if}
          <Icon name="mic" size={15} />
        </button>
      {:else}
        <MarkCircle size={26} label="Uuli" />
        <span
          class="text-body max-w-64 min-w-0 truncate font-medium {working || flash || waiting
            ? ''
            : 'hidden'}"
          role="status"
        >
          {#if working}
            <span class="text-content-secondary flex items-center gap-2 pe-2.5">
              <span class="flex gap-0.5" aria-hidden="true">
                {#each [0, 1, 2] as d (d)}
                  <span
                    class="think-dot bg-accent size-1.5 rounded-full"
                    style:animation-delay="{d * 160}ms"
                  ></span>
                {/each}
              </span>
              <span class="truncate">{working}</span>
            </span>
          {:else if flash}
            {#key flash}
              <span class="settle-in text-content-primary flex items-center gap-1.5 pe-2.5">
                <Icon name="check" size={14} stroke={2.4} class="text-status-success-label" />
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

    {#if unfolded}
      <div
        class="border-border-subtle flex flex-col gap-2 px-2.5 pb-2.5 {edge === 'bottom'
          ? 'border-b pt-2.5'
          : 'border-t pt-2.5'}"
      >
        {#if result}
          <div class="speak-in flex flex-col gap-2">
            {#if mode === 'draft'}
              <textarea
                bind:value={result}
                aria-label="The draft"
                rows="5"
                class="field text-body max-h-64 resize-none px-3 py-2"></textarea>
              <div class="flex gap-1.5">
                <Button
                  size="sm"
                  class="flex-1"
                  disabled={!seen.bundle}
                  title="Pastes the draft into the text box. Uuli never sends it."
                  onclick={insert}
                >
                  Put it in {seen.app ?? 'the app'}
                </Button>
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
              </div>
            {:else}
              <p
                class="copyable text-reading text-content-primary max-h-72 overflow-y-auto whitespace-pre-wrap"
              >
                {result}
              </p>
              <div>
                <Button size="sm" variant="secondary" onclick={copy}>
                  <Icon name="copy" size={14} /> Copy
                </Button>
              </div>
            {/if}
            {#if sawLine}
              <p class="text-caption text-content-muted flex items-center gap-1.5">
                <Icon name="eye" size={12} />
                {sawLine} Nothing was kept.
              </p>
            {/if}
          </div>
        {/if}

        <form
          class="flex items-center gap-1.5"
          onsubmit={(e) => {
            e.preventDefault();
            // An empty line asks nothing: the buttons say what Uuli can do with no words.
            if (text.trim()) void go('ask');
          }}
        >
          <input
            bind:this={input}
            bind:value={text}
            onpointerdown={() => void shell('pill_keys')}
            onfocus={() => (typing = true)}
            onblur={() => (typing = false)}
            onkeydown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void go('draft');
              }
            }}
            placeholder={listening
              ? 'Listening…'
              : result
                ? 'Ask something else'
                : app
                  ? `Ask about ${app}, or say what to reply`
                  : 'Ask Uuli anything'}
            aria-label="What you want"
            class="field text-body h-9 min-w-0 flex-1 px-3"
          />
        </form>

        {#if app}
          <!-- What to do with no words, and at the end what Uuli looks at when asked. -->
          <div class="flex flex-wrap items-center gap-1.5">
            {#if !result}
              <Button
                size="sm"
                title="Writes a reply as you would. Command Return does the same."
                onclick={() => go('draft')}
              >
                Draft a reply
              </Button>
              <Button size="sm" variant="secondary" onclick={() => go('explain')}>
                Explain this
              </Button>
            {/if}
            <span class="flex-1"></span>
            <Chip
              pressed={withWindow && !regions.length}
              title={regions.length
                ? 'Uuli looks at the regions you marked instead'
                : withWindow
                  ? `Uuli takes one picture of the ${app} window when you ask. Click to ask without one.`
                  : 'Uuli asks without a picture. Click to let it look at the window.'}
              onclick={() => (withWindow = !withWindow)}
            >
              <Icon name="eye" size={13} /> Window
            </Chip>
            <Chip
              title="Drag over the part of the screen Uuli should look at"
              onclick={() => void pick()}
            >
              <Icon name="plus" size={13} /> Region
            </Chip>
          </div>
        {/if}

        {#if regions.length}
          <ul class="flex flex-wrap gap-1.5">
            {#each regions as r, i (r.id)}
              <li
                class="bg-surface-inset text-small text-content-secondary flex h-7 items-center gap-1.5 rounded-full ps-3 pe-1"
              >
                <Icon name="image" size={13} />
                Region {i + 1}
                <span class="text-content-muted">
                  {Math.round(r.size.width)} × {Math.round(r.size.height)}
                </span>
                <button
                  type="button"
                  class="pressable hover:text-content-primary grid size-5 place-items-center rounded-full"
                  aria-label="Take region {i + 1} away"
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
              When you ask here, Uuli takes one picture of the window in front, or the part you
              mark. It reads it on this Mac, covers any password or code, and sends it to your AI
              for that one answer. Nothing is kept. You can turn this off in Settings.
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
                class="text-small settle-in flex items-start gap-1.5 {noteGood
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
            {/key}
          {/if}
        </div>
      </div>
    {/if}
  </div>
</main>
