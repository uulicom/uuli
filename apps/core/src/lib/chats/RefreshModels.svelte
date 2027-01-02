<script module lang="ts">
  const attempted = new Map<string, number>();
</script>

<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { send } from '#lib/api.ts';
  import type { ChatProfile } from './models.ts';
  import { AI_NAME } from './progress.ts';
  let {
    profile,
    disabled = false,
    automatic = false,
    children
  }: {
    profile: ChatProfile;
    disabled?: boolean;
    automatic?: boolean;
    children?: Snippet;
  } = $props();
  let busy = $state(false);
  let failure = $state('');
  $effect(() => {
    if (!automatic || disabled || profile.signInId || profile.cli !== 'claude') return;
    if (profile.discovery !== 'fallback' && profile.discovery !== 'cached') return;
    // Reopening the popover after a failed lookup should not keep starting Claude.
    if (Date.now() - (attempted.get(profile.id) ?? 0) < 60_000) return;
    untrack(() => void refresh());
  });
  async function refresh() {
    const id = profile.id;
    if (busy) return;
    attempted.set(id, Date.now());
    busy = true;
    failure = '';
    try {
      const result = await send<{ ok: boolean }>('/api/chat-models', 'POST', { refresh: id });
      if (!result.ok) failure = id;
      window.dispatchEvent(new Event('uuli-chat-models'));
    } catch {
      failure = id;
    } finally {
      busy = false;
    }
  }
</script>

<div class="min-w-0 max-w-full">
  <div class="flex min-w-0 items-center gap-1">
    {#if children}<div class="min-w-0 flex-1">{@render children()}</div>{/if}
    <button
      class="pressable grid size-7 shrink-0 place-items-center rounded-6 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary disabled:opacity-50"
      type="button"
      aria-label="Refresh models"
      title={busy ? 'Refreshing models…' : 'Refresh models'}
      aria-busy={busy}
      disabled={busy || disabled || !!profile.signInId}
      onclick={refresh}
    >
      <Icon name="refresh" size={15} class={busy ? 'motion-safe:animate-spin' : ''} />
    </button>
  </div>
  <div role="status" class="text-caption text-content-secondary">
    {#if busy}<span class="sr-only">Refreshing models…</span>
    {:else if profile.discovery === 'verify'}Test this agent again in Settings.
    {:else if profile.discovery === 'offline'}{AI_NAME[profile.cli]} is offline.
    {:else if profile.discovery === 'empty'}No chat models installed.
    {:else if failure === profile.id}Couldn’t refresh models.
    {:else if profile.discovery === 'cached'}Showing cached models.
    {:else if profile.discovery === 'fallback'}Showing default choices.{/if}
  </div>
</div>
