<script lang="ts">
  import { onMount } from 'svelte';
  import { phoneTerminals, watchPhoneTerminals } from './terminal-starts.svelte.ts';
  import PhoneTerminalRequests from './PhoneTerminalRequests.svelte';
  onMount(watchPhoneTerminals);
</script>

{#if phoneTerminals.requests.length || phoneTerminals.running.length}
  <aside
    aria-label="Phone terminals"
    class="fixed end-4 top-14 z-50 grid max-h-[75dvh] w-[min(24rem,94vw)] gap-2 overflow-y-auto"
  >
    <PhoneTerminalRequests />
  </aside>
{/if}
