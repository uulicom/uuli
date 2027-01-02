<script lang="ts">
  import { send } from '#lib/api.ts';
  import type { ChatProfile } from './models.ts';
  import { AI_NAME } from './progress.ts';
  let { profile, disabled = false }: { profile: ChatProfile; disabled?: boolean } = $props();
  let busy = $state(false);
  let failure = $state('');
  async function refresh() {
    const id = profile.id;
    if (busy) return;
    busy = true;
    failure = '';
    try {
      await send('/api/chat-models', 'POST', { refresh: id });
      window.dispatchEvent(new Event('uuli-chat-models'));
    } catch {
      failure = id;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-wrap items-center gap-1 text-caption text-content-secondary">
  <span role="status">
    {#if failure === profile.id}Couldn’t refresh models.
    {:else if profile.discovery === 'verify'}Test this agent again in Settings.
    {:else if profile.discovery === 'offline'}{AI_NAME[profile.cli]} is offline.
    {:else if profile.discovery === 'empty'}No chat models installed.
    {:else if profile.discovery === 'cached'}Showing cached models.
    {:else if profile.discovery === 'fallback'}Showing default choices.{/if}
  </span>
  <button
    class="pressable rounded-6 px-1.5 py-1 font-medium text-accent-label hover:underline"
    type="button"
    disabled={busy || disabled || !!profile.signInId}
    onclick={refresh}
  >
    {busy ? 'Refreshing…' : 'Refresh models'}
  </button>
</div>
