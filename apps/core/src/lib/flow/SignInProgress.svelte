<script lang="ts">
  import type { ProviderConnection } from './provider-connection.svelte.ts';
  let { connection }: { connection: ProviderConnection } = $props();
</script>

{#if connection.waiting}
  <div
    class="text-small text-content-secondary flex flex-wrap items-center justify-center gap-x-4 gap-y-1"
  >
    <span role="status">{connection.waiting.message}</span>
    {#if connection.waiting.signInUrl}
      <a
        class="text-content-link underline underline-offset-2"
        href={connection.waiting.signInUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open sign-in page
      </a>
    {/if}
    <button class="underline underline-offset-2" onclick={connection.cancel}>Cancel</button>
  </div>
{/if}
