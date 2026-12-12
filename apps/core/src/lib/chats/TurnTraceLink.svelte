<script lang="ts">
  // "Turn details" under one chat answer: reads the turn's trace on the first open only.
  import { slide } from 'svelte/transition';
  import { READ_FAILED } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import TurnTrace from './TurnTrace.svelte';
  import type { TurnTrace as Trace } from './turn-trace.ts';

  let { chat, message }: { chat: string; message: string } = $props();

  let open = $state(false);
  let read = $state<
    { state: 'idle' | 'reading' | 'none' | 'failed' } | { state: 'read'; trace: Trace }
  >({ state: 'idle' });

  async function toggle() {
    open = !open;
    if (!open || read.state === 'read' || read.state === 'reading') return;
    read = { state: 'reading' };
    try {
      const r = await fetch(
        `/api/chats/${encodeURIComponent(chat)}/debug/${encodeURIComponent(message)}`
      );
      // 404: the switch was off when this turn ran, or its traces were cleared.
      if (r.status === 404) read = { state: 'none' };
      else if (!r.ok) read = { state: 'failed' };
      else read = { state: 'read', trace: (await r.json()) as Trace };
    } catch {
      read = { state: 'failed' };
    }
  }
</script>

<div>
  <button
    type="button"
    class="text-content-muted hover:text-content-secondary text-caption pressable -ms-1 flex items-center gap-1 rounded-4 px-1"
    aria-expanded={open}
    onclick={() => void toggle()}
  >
    <span
      class="ease-out-soft flex transition-transform duration-(--motion-fast) {open
        ? 'rotate-90'
        : ''}"
    >
      <Icon name="chevron-right" size={12} stroke={2} />
    </span>
    Turn details
  </button>
  {#if open}
    <div
      class="mt-2 rounded-12 bg-surface-card border border-border-subtle p-3 overflow-auto"
      transition:slide={{ duration: ms(200) }}
    >
      {#if read.state === 'read'}
        <TurnTrace trace={read.trace} />
      {:else if read.state === 'none'}
        <p class="text-content-muted text-caption">No trace kept for this turn.</p>
      {:else if read.state === 'failed'}
        <p class="text-content-muted text-caption">{READ_FAILED}</p>
      {:else}
        <p class="text-content-muted text-caption">Reading...</p>
      {/if}
    </div>
  {/if}
</div>
