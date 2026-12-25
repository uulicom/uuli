<script lang="ts">
  import { onMount, tick } from 'svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Notifications from '../pill/Notifications.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import { followPermits, permits } from '#lib/permits/permits.svelte.ts';
  import { hudCounts, HUD_CHANNEL, type HudChat } from '#lib/chats/hud.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { Listener, SpeechModelError } from '#lib/voice/listen.ts';
  import { MicrophoneError } from '#lib/voice/inputs.ts';
  type Mode = 'ask' | 'dictate' | 'activity';
  let mode = $state<Mode | null>(null);
  let rows = $state<HudChat[]>([]);
  const counts = $derived(hudCounts(rows, permits.asks));
  const pending = $derived(counts.decisions);
  const border =
    import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV
      ? 'border-dev-profile'
      : 'border-accent';
  onMount(followPermits);
  let hover = $state(false);
  let delay: ReturnType<typeof setTimeout>;
  function enter() {
    clearTimeout(delay);
    if (!mode) hover = true;
  }
  function leave() {
    clearTimeout(delay);
    delay = setTimeout(() => (hover = false), 240);
  }
  let press: { x: number; y: number } | undefined;
  let dragged = false;
  function move(e: PointerEvent) {
    if (!press || !e.buttons || Math.hypot(e.screenX - press.x, e.screenY - press.y) < 5) return;
    press = undefined;
    dragged = true;
    void call('drag');
  }
  const shape = $derived(mode ? null : hover ? 'hover' : pending ? 'notify' : 'collapse');
  let ready = $state(false);
  $effect(() => {
    if (ready && shape) void call(shape);
  });

  let phase = $state<'idle' | 'opening' | 'listening' | 'transcribing' | 'asking'>('idle');
  let text = $state('');
  let answer = $state('');
  let note = $state('');
  let input = $state<HTMLTextAreaElement>();
  let listener: Listener | undefined;
  let serial = 0;
  let timeout: ReturnType<typeof setTimeout>;
  let request: AbortController | undefined;
  const bridge = (
    globalThis as {
      __TAURI_INTERNALS__?: {
        invoke(command: string, args: Record<string, unknown>): Promise<void>;
      };
    }
  ).__TAURI_INTERNALS__;
  async function call(action: string, id?: number, text?: string, target?: string) {
    if (!bridge) return false;
    try {
      await bridge.invoke('hud_action', { action, id, text, target });
      return true;
    } catch {
      return false;
    }
  }
  let ticket: number | undefined;
  function release() {
    if (ticket) void call('cancel', ticket);
    ticket = undefined;
  }
  function reset() {
    clearTimeout(timeout);
    request?.abort();
    listener?.cancel();
    listener = undefined;
    release();
    serial++;
    phase = 'idle';
    text = '';
    answer = '';
    note = '';
  }
  function close() {
    reset();
    hover = false;
    mode = null;
  }
  async function open(next: Mode) {
    if (phase !== 'idle') return;
    reset();
    mode = next;
    await call('expand');
    await tick();
    if (next === 'ask') input?.focus();
  }
  async function ask() {
    if (!text.trim() || phase !== 'idle') return;
    const id = serial;
    request = new AbortController();
    phase = 'asking';
    note = '';
    answer = '';
    try {
      const r = await fetch('/api/overlay', {
        method: 'POST',
        signal: request.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'ask', context: {}, instruction: text.trim() })
      });
      const body = await r.json();
      if (id !== serial) return;
      if (!r.ok || !body.text) note = body.error || 'Uuli couldn’t answer. Try again.';
      else {
        answer = body.text;
        note = body.note || '';
      }
    } catch {
      if (id === serial) note = 'Uuli couldn’t answer. Try again.';
    } finally {
      if (id === serial) phase = 'idle';
    }
  }
  async function voice(kind: 'ask' | 'dictate', key = false) {
    if (phase === 'listening') {
      await finish();
      return;
    }
    if (phase !== 'idle') return;
    if (kind === 'dictate' && mode !== null && text.trim()) {
      note = 'Copy or close this draft before dictating again.';
      return;
    }
    const id = ++serial;
    const auto = platform.os === 'win32' && key && kind === 'dictate' && mode === null;
    mode = kind;
    phase = 'opening';
    note = '';
    answer = '';
    const recording = new Listener(platform.os);
    listener = recording;
    try {
      await call(auto ? 'listen' : 'expand');
      if (id !== serial) return;
      timeout = setTimeout(() => {
        if (id !== serial) return;
        recording.cancel();
        release();
        serial++;
        listener = undefined;
        phase = 'idle';
        note = 'The microphone didn’t start. Check access and try again.';
        void call('expand');
      }, 30000);
      await recording.start('pill');
      if (id !== serial) return;
      clearTimeout(timeout);
      phase = 'listening';
      timeout = setTimeout(() => {
        release();
        void finish();
      }, 120000);
    } catch (e) {
      recording.cancel();
      if (id !== serial) return;
      clearTimeout(timeout);
      release();
      listener = undefined;
      phase = 'idle';
      note = e instanceof MicrophoneError ? e.message : 'Check microphone access and try again.';
      void call('expand');
    }
  }
  async function finish() {
    if (!listener || phase !== 'listening') return;
    const id = serial;
    clearTimeout(timeout);
    phase = 'transcribing';
    try {
      const words = (await listener.stop(mode === 'dictate')).trim();
      if (id !== serial) return;
      listener = undefined;
      if (!words) note = 'No speech detected. Try again.';
      else if (mode === 'dictate' && ticket && (await call('paste', ticket, words))) {
        if (serial === id) close();
        return;
      } else if (serial === id) {
        text = [text, words].filter(Boolean).join(' ');
        if (ticket) note = 'The original field isn’t available. Copy your transcript instead.';
      }
    } catch (e) {
      if (serial !== id) return;
      listener?.cancel();
      note =
        e instanceof SpeechModelError
          ? e.message
          : 'Couldn’t transcribe this recording. Try again.';
    } finally {
      if (serial === id) {
        listener = undefined;
        phase = 'idle';
        void call('expand');
        release();
      }
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(answer || text);
      note = 'Copied.';
    } catch {
      input?.select();
      note = 'Select the text and press Ctrl+C.';
    }
  }
  onMount(() => {
    const channel = new BroadcastChannel(HUD_CHANNEL);
    channel.onmessage = ({ data }) => {
      if (Array.isArray(data?.rows)) rows = data.rows;
    };
    channel.postMessage('snapshot');
    function key(e: Event) {
      const action = (e as CustomEvent).detail;
      if (typeof action === 'number') {
        if (mode === null && phase === 'idle') {
          ticket = action;
          void voice('dictate', true);
        } else {
          void call('cancel', action);
          if (mode === 'dictate' && phase === 'listening') void finish();
        }
        return;
      }
      if (action === 'dictate' && (mode === null || mode === 'dictate'))
        void voice('dictate', true);
      if (action === 'ask' && mode === null) void open('ask');
    }
    void call('ready').then(() => {
      ready = true;
    });
    window.addEventListener('hud-key', key);
    return () => {
      reset();
      clearTimeout(delay);
      channel.close();
      window.removeEventListener('hud-key', key);
    };
  });
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape') close();
  }}
/>
<svelte:head><title>Uuli HUD</title></svelte:head>
<main
  class:expanded={!!mode}
  class="shadow-2 {border} {mode || hover ? 'bg-surface-card' : 'bg-ink-900'}"
  class:rest={!mode && !hover}
  class:notify={!mode && !hover && pending > 0}
  onpointerenter={enter}
  onpointerleave={leave}
>
  {#if !mode}
    {#if hover}
      <button
        title="Dictate"
        aria-label="Dictate"
        class="bg-surface-inset"
        onclick={() => voice('dictate')}
      >
        <Icon name="mic" size={16} />
      </button>
      <button
        title="Ask Uuli"
        class="text-caption font-semibold text-content-muted"
        onclick={() => open('ask')}
      >
        Ask Uuli
      </button>
    {/if}
    <button
      class="mark cursor-grab"
      title="Point here to ask Uuli. Drag to move."
      aria-label={pending ? pending + ' decisions waiting' : 'Uuli'}
      onpointerdown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragged = false;
        press = { x: e.screenX, y: e.screenY };
      }}
      onpointermove={move}
      onpointerup={() => (press = undefined)}
      onpointercancel={() => (press = undefined)}
      onclick={() => {
        if (dragged) return;
        if (pending) void open('activity');
        else void voice('ask');
      }}
    >
      {#if pending && !hover}<UuliDraw loop width={48} /><small role="status">
          {pending > 99 ? '99+' : pending}
        </small>
      {:else}<MarkCircle size={hover ? 26 : 32} label="Uuli" />{/if}
    </button>
    {#if hover}
      <button
        title="Open Uuli"
        class="text-caption text-accent-label font-semibold gap-1"
        onclick={() => call('main')}
      >
        Open Uuli <Icon name="external" size={13} />
      </button>
      <button
        title="Chat activity"
        aria-label={'Notifications, ' + pending + ' waiting'}
        class="text-accent-label gap-1"
        onclick={() => open('activity')}
      >
        <Icon
          name="bell"
          size={17}
        />{#if pending}{pending}{:else if counts.running}{counts.running}{/if}
      </button>
    {/if}
  {:else}
    <header class="flex items-center gap-2">
      <MarkCircle size={26} /><strong class="flex-1">
        {mode === 'ask' ? 'Ask Uuli' : mode === 'activity' ? 'Chat activity' : 'Dictation'}
      </strong><button title="Close" aria-label="Close" onclick={close}>
        <Icon name="x" size={16} />
      </button>
    </header>
    {#if mode === 'activity'}
      <div class="min-h-0 flex-1 overflow-auto">
        <Notifications
          {rows}
          {close}
          openTarget={(chat, target) => call('chat', undefined, chat, target)}
        />
        {#each rows as row (row.id)}
          <button
            class="w-full gap-2 py-2 text-start"
            onclick={async () => {
              if (await call('chat', undefined, row.id)) close();
              else note = 'Open Uuli to review this chat.';
            }}
          >
            <span class="flex-1 truncate">{row.title}</span><span class="text-accent-label">
              {row.status === 'waiting' ? 'Review' : row.status}
            </span>
          </button>
        {/each}
      </div>
    {:else}
      {#if phase !== 'idle'}
        <div role="status" class="grid flex-1 place-items-center text-accent-label">
          {phase === 'opening'
            ? 'Starting microphone…'
            : phase === 'listening'
              ? 'Listening…'
              : phase === 'asking'
                ? 'Thinking…'
                : 'Transcribing…'}
        </div>
      {:else if answer}
        <div class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap select-text">{answer}</div>
      {:else}
        <textarea
          class="min-h-0 flex-1 resize-none rounded-xl bg-surface-inset p-3"
          bind:this={input}
          bind:value={text}
          aria-label={mode === 'ask' ? 'Question' : 'Transcript'}
          placeholder={mode === 'ask'
            ? 'Type or speak your question'
            : 'Press the microphone to dictate'}
          onkeydown={(e) => {
            if (mode === 'ask' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void ask();
            }
          }}></textarea>
      {/if}
      <footer class="flex items-center gap-2">
        {#if phase === 'idle' || phase === 'listening'}<button
            class="gap-1 px-2"
            onclick={() => voice(mode === 'ask' ? 'ask' : 'dictate')}
          >
            <Icon name={phase === 'listening' ? 'stop' : 'mic'} size={17} />{phase === 'listening'
              ? 'Finish'
              : 'Speak'}
          </button>{/if}
        {#if phase === 'idle' && (answer || text.trim())}<button class="gap-1 px-2" onclick={copy}>
            <Icon name="copy" size={15} />Copy
          </button>{/if}
        {#if mode === 'ask' && phase === 'idle'}<button
            class="ms-auto bg-accent-surface px-4 text-accent-label"
            disabled={!text.trim()}
            onclick={() => {
              if (answer) {
                text = '';
                answer = '';
                note = '';
              } else void ask();
            }}
          >
            {answer ? 'New question' : 'Ask'}
          </button>{/if}
      </footer>
    {/if}
    {#if note}<p role="status" class="text-small text-content-secondary max-h-16 overflow-auto">
        {note}
      </p>{/if}
  {/if}
</main>

<style>
  :global(html),
  :global(body) {
    background: transparent !important;
    overflow: hidden;
  }
  main {
    display: flex;
    align-items: center;
    justify-content: space-evenly;
    border-radius: 24px;
    border-width: 1px;
    margin: 4px;
    block-size: calc(100% - 8px);
  }
  main:not(.rest):not(.expanded) {
    display: grid;
    grid-template-columns: 42px 1fr 36px 1fr 42px;
    justify-items: center;
  }
  main.rest {
    inline-size: 34px;
    block-size: 34px;
    margin: 3px;
    border-radius: 50%;
  }
  main.notify {
    inline-size: 68px;
    block-size: 68px;
    margin: 6px;
    border-width: 2px;
  }
  .mark {
    position: relative;
    border-radius: 50%;
    touch-action: none;
  }
  .rest .mark {
    inline-size: 100%;
    block-size: 100%;
  }
  .mark:hover {
    background: transparent;
  }
  main:not(.rest) {
    font-size: 14px;
  }
  main.expanded {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding: 14px;
    border-radius: 18px;
  }
  button {
    display: flex;
    align-items: center;
    justify-content: center;
    min-inline-size: 29px;
    min-block-size: 32px;
    border-radius: 12px;
  }
  button:hover {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
  }
  small {
    position: absolute;
    inset-block-start: -4px;
    inset-inline-end: -2px;
    background: var(--color-accent-label);
    color: var(--color-surface-page);
    border-radius: 10px;
    padding-inline: 4px;
    font-size: 11px;
  }
</style>
