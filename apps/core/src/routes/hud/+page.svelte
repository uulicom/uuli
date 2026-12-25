<script lang="ts">
  import { onMount, tick } from 'svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { HUD_CHANNEL, type HudChat } from '#lib/chats/hud.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { Listener, SpeechModelError } from '#lib/voice/listen.ts';
  import { MicrophoneError } from '#lib/voice/inputs.ts';
  type Mode = 'ask' | 'dictate' | 'activity';
  let mode = $state<Mode | null>(null);
  let rows = $state<HudChat[]>([]);
  let pending = $derived(rows.filter((r) => r.status === 'waiting').length);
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
  async function call(action: string, id?: number, text?: string) {
    if (!bridge) return false;
    try {
      await bridge.invoke('hud_action', { action, id, text });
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
    mode = null;
    void call('collapse');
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
    void call('ready');
    window.addEventListener('hud-key', key);
    return () => {
      reset();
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
<main class:expanded={!!mode}>
  {#if !mode}
    <button
      title="Move HUD"
      aria-label="Move HUD"
      class="cursor-grab"
      onpointerdown={() => void call('drag')}
    >
      <Icon name="grip" size={15} />
    </button>
    <button title="Open Uuli" onclick={() => void call('main')}><MarkCircle size={30} /></button>
    <button title="Ask Uuli" aria-label="Ask Uuli" onclick={() => open('ask')}>
      <Icon name="chat" size={18} />
    </button>
    <button title="Dictate" aria-label="Dictate" onclick={() => voice('dictate')}>
      <Icon name="mic" size={18} />
    </button>
    <button
      class="relative"
      title="Chat activity"
      aria-label={'Chat activity, ' + pending + ' waiting'}
      onclick={() => open('activity')}
    >
      <Icon name="activity" size={18} />{#if rows.length}<small>
          {pending || rows.length}
        </small>{/if}
    </button>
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
        {:else}<p class="text-content-secondary mt-5 text-center">You’re all caught up.</p>{/each}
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
    block-size: 100%;
    border-radius: 24px;
    background: var(--color-surface-card);
    border: 1px solid var(--color-border-control);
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
